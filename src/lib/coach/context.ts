import {
  getAthleteMemory,
  getRecentDailyState,
  renderAthleteMemory,
  type DailyState,
} from "@/lib/coach/agent";
import { formatPace } from "@/lib/coach/session-format";
import { pool } from "@/lib/db";
import {
  getRacesByUserId,
  getTrainingConfigurationByUserId,
  getUserProfileByUserId,
} from "@/lib/dashboard/user-settings";
import type { ActivityIntervals } from "@/lib/intervals/activity-detail";
import { getActiveNoRunWindows } from "@/lib/dashboard/no-run-windows";
import { classifyMissedRunDisposition } from "@/lib/coach/missed-run";
import { buildRecoveryReadiness } from "@/lib/coach/recovery-policy";
import { todayInTimeZone } from "@/lib/time";
import { getPlanWeeks } from "@/lib/training-plans/macro-store";
import { computeFuelingTarget } from "@/lib/training-plans/fueling-targets";
import { weeksToRace } from "@/lib/training-plans/views";
import { buildAthleteHistorySummary } from "@/lib/training-plans/history-summary";
import { computeRaceCalendarPlanning } from "@/lib/training-plans/race-calendar";
import { getLatestTrainingPlanByUserId } from "@/lib/training-plans/store";

type RecentDoneRow = {
  workout_date: string | Date;
  workout_type: string | null;
  coach_feedback: string | null;
  act_distance_m: string | number | null;
  act_moving_time_s: number | null;
  act_avg_hr: number | null;
  act_max_hr: number | null;
  act_pace_s_per_km: string | number | null;
  act_intervals: ActivityIntervals | null;
};

function numOrNull(value: string | number | null): number | null {
  if (value === null) return null;
  const n = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

function ymd(value: string | Date): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value;
}

/**
 * Compact lines from recent parsed daily state (sleep, soreness, fatigue,
 * stress, motivation, fueling) — what the runner has told us in their own
 * words. Drops empty days so the coach only sees real signal.
 */
function summarizeDailyState(states: DailyState[]): string[] {
  const out: string[] = [];
  for (const s of states.slice(0, 5)) {
    const bits: string[] = [];
    if (s.sleepHours != null) bits.push(`slept ${s.sleepHours}h`);
    if (s.sleepQuality) bits.push(`sleep ${s.sleepQuality}`);
    if (s.soreness) bits.push(`sore: ${String(s.soreness)}`);
    if (s.fatigueLevel) {
      bits.push(
        `fatigue ${s.fatigueLevel}${s.fatigueTrajectory ? ` (${s.fatigueTrajectory})` : ""}${s.fatigueType ? `, ${s.fatigueType}` : ""}`,
      );
    } else if (s.fatigueTrajectory) {
      bits.push(`fatigue ${s.fatigueTrajectory}`);
    }
    if (s.workStress) bits.push(`work stress ${s.workStress}`);
    if (s.motivation) bits.push(`motivation ${s.motivation}`);
    if (s.fueling) bits.push(`fuelling: ${String(s.fueling)}`);
    if (s.injurySeverity === "moderate" || s.injurySeverity === "severe") {
      bits.push(`INJURY signal (${s.injurySeverity}) — offer to ease/pause and recommend a physio`);
    }
    if (bits.length) out.push(`- ${s.date}: ${bits.join("; ")}.`);
  }
  return out;
}

function addDaysUTC(date: string, days: number) {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function formatRaceTime(totalMinutes: number | null) {
  if (totalMinutes === null) return null;
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${h}:${m.toString().padStart(2, "0")}`;
}

function formatDateShort(date: string) {
  return new Intl.DateTimeFormat("en", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

/**
 * Compact, token-bounded snapshot of the athlete for the coach's system
 * prompt: who they are, their goal, the week ahead, recent training, and
 * current fitness/recovery.
 */
export async function buildCoachContext(userId: string): Promise<string> {
  const [
    profile,
    config,
    plan,
    history,
    wellness,
    weeks,
    recentDone,
    races,
    memory,
    recentState,
  ] = await Promise.all([
      getUserProfileByUserId(userId),
      getTrainingConfigurationByUserId(userId),
      getLatestTrainingPlanByUserId(userId),
      buildAthleteHistorySummary(userId),
      pool.query<{
        ctl: string | null;
        atl: string | null;
        form: string | null;
        resting_hr: number | null;
      }>(
        `SELECT ctl, atl, form, resting_hr
         FROM intervals_wellness
         WHERE user_id = $1 AND ctl IS NOT NULL
         ORDER BY date DESC LIMIT 1`,
        [userId],
      ),
      getPlanWeeks(userId),
      pool.query<RecentDoneRow>(
        `SELECT w.workout_date, w.workout_type, w.coach_feedback,
                a.distance_m AS act_distance_m,
                a.moving_time_s AS act_moving_time_s,
                a.average_heartrate AS act_avg_hr,
                a.max_heartrate AS act_max_hr,
                a.average_pace_s_per_km AS act_pace_s_per_km,
                a.intervals AS act_intervals
         FROM training_plan_workouts w
         JOIN intervals_activities a ON a.id = w.completed_activity_id
         WHERE w.user_id = $1 AND w.status = 'completed'
           AND w.workout_date >= CURRENT_DATE - 7
         ORDER BY w.workout_date DESC
         LIMIT 6`,
        [userId],
      ),
      getRacesByUserId(userId),
      getAthleteMemory(userId),
      getRecentDailyState(userId, 10),
    ]);

  const today = todayInTimeZone(profile?.timezone);

  const lines: string[] = [];

  const athleteRegion =
    profile?.countryCode === "OTHER"
      ? `outside Singapore; timezone ${profile.timezone ?? "unknown"}`
      : "based in Singapore / Southeast Asia";
  lines.push(`Athlete: ${profile?.name ?? "the runner"} (${athleteRegion}).`);

  if (config?.raceDate) {
    const parts = [`race date ${config.raceDate}`];
    if (config.targetDistance != null) {
      parts.push(`${config.targetDistance} ${config.targetDistanceUnit ?? "km"}`);
    }
    const time = formatRaceTime(config.targetRaceTimeMinutes);
    if (time) parts.push(`target ${time}`);
    if (config.targetSurface) parts.push(config.targetSurface.replaceAll("_", " "));
    if (config.raceAmbition) parts.push(`ambition: ${config.raceAmbition.replaceAll("_", " ")}`);
    lines.push(`Goal: ${parts.join(", ")}.`);
    if (config.goalsDescription) {
      lines.push(`Goal notes: ${config.goalsDescription}`);
    }
  } else {
    lines.push("Goal: no target race set yet.");
  }
  if (config?.availableDays?.length || config?.preferredLongRunDay) {
    const parts = [];
    if (config.availableDays?.length) {
      parts.push(`run days ${config.availableDays.join(", ")}`);
    }
    if (config.preferredLongRunDay) {
      parts.push(`preferred long run ${config.preferredLongRunDay}`);
    }
    lines.push(`Training availability: ${parts.join("; ")}.`);
  }

  // Full race calendar so the coach is aware of B/C races (and any further A's),
  // not just the anchor. Read-only context — the engine doesn't tailor for B/C
  // yet (that's the coaching sprint); this just lets chat reference them.
  const calendar = computeRaceCalendarPlanning(races, today);
  const extra = calendar.upcomingRaces.filter(
    (r) => r.raceId !== calendar.anchorRace?.raceId,
  );
  if (extra.length > 0) {
    const items = calendar.upcomingRaces.slice(0, 6).map((r) => {
      const when = formatDateShort(r.raceDate);
      return `${r.priority} ${when}${r.name ? ` (${r.name})` : ""}`;
    });
    lines.push(
      `Race calendar — ${items.join("; ")}. A = goal race (drives the plan), B = sharpen & race with light local easing, C = hard session / fun run. B/C races do not change the plan anchor.`,
    );
  }

  // Editable races WITH their ids, so manage_races can update/remove/complete a
  // specific one. Planned + future only (what the runner would still change).
  const editableRaces = races.filter(
    (r) => r.status === "planned" && r.raceDate >= today,
  );
  if (editableRaces.length > 0) {
    lines.push(
      "Races on file (pass the id to manage_races to update/remove/complete):",
      ...editableRaces.slice(0, 8).map((r) => {
        const dist = r.distance ? ` · ${r.distance}${r.distanceUnit ?? "km"}` : "";
        return `- ${r.raceId} · ${r.priority} · ${r.raceDate}${r.name ? ` · ${r.name}` : ""}${dist}`;
      }),
    );
  }

  if (plan?.workouts.length) {
    const upcoming = plan.workouts
      .filter((w) => w.date >= today)
      .slice(0, 7)
      .map((w) => {
        const dist = w.plannedDistanceKm ? ` ${w.plannedDistanceKm}km` : "";
        return `- ${w.date}: ${w.workoutType ?? "run"}${dist} — ${w.description}`;
      });
    if (upcoming.length) {
      lines.push("Upcoming sessions:", ...upcoming);
    }
  } else {
    lines.push("No active plan yet.");
  }

  const current = weeks.find(
    (w) => today >= w.startDate && today <= addDaysUTC(w.startDate, 6),
  ) ?? null;
  if (weeks.length > 0) {
    const parts = [`Periodization: week ${current?.weekNumber ?? "?"} of ${weeks.length}`];
    if (current?.phase) parts.push(`${current.phase} phase`);
    if (current?.trainingPhaseTitle) {
      parts.push(`training phase ${current.trainingPhaseTitle}`);
    }
    if (current?.trainingPhaseWeek && current?.trainingPhaseWeeks) {
      parts.push(`phase week ${current.trainingPhaseWeek}/${current.trainingPhaseWeeks}`);
    }
    if (current?.targetKm != null) parts.push(`target ${Math.round(current.targetKm)}km`);
    if (current?.longRunKm != null) {
      parts.push(`long run ${Math.round(current.longRunKm)}km`);
    }
    if (current?.targetDurationMin != null) {
      parts.push(`target ${Math.round(current.targetDurationMin)}min`);
    }
    if (current?.longRunDurationMin != null) {
      parts.push(`long run ${Math.round(current.longRunDurationMin)}min`);
    }
    lines.push(`${parts.join(", ")}.`);
    if (current?.focus) {
      lines.push(`This week's focus: ${current.focus}`);
    }
    if (current?.trainingPhaseGoal) {
      lines.push(`This phase's purpose: ${current.trainingPhaseGoal}`);
    }
  }

  if (
    plan?.plan.methodologyKey ||
    plan?.plan.bookScheduleKey ||
    plan?.plan.volumeRuleVersion ||
    plan?.plan.phaseStrategyVersion ||
    current
  ) {
    const readinessAudit =
      plan?.plan.phaseStrategyAudit &&
      typeof plan.plan.phaseStrategyAudit.readiness === "object" &&
      plan.plan.phaseStrategyAudit.readiness !== null
        ? (plan.plan.phaseStrategyAudit.readiness as Record<string, unknown>)
        : null;
    const parts = [
      plan?.plan.methodologyKey ? `methodology ${plan.plan.methodologyKey}` : null,
      plan?.plan.bookScheduleKey ? `book schedule ${plan.plan.bookScheduleKey}` : null,
      plan?.plan.volumeRuleVersion ? `volume rule ${plan.plan.volumeRuleVersion}` : null,
      plan?.plan.phaseStrategyVersion ? `phase strategy ${plan.plan.phaseStrategyVersion}` : null,
      plan?.plan.phaseStrategySummary ? `strategy ${plan.plan.phaseStrategySummary}` : null,
      typeof plan?.plan.phaseStrategyAudit?.mode === "string"
        ? `strategy mode ${plan.plan.phaseStrategyAudit.mode}`
        : null,
      typeof plan?.plan.phaseStrategyAudit?.raceBuildWeeks === "number"
        ? `race build window ${plan.plan.phaseStrategyAudit.raceBuildWeeks} weeks including taper`
        : null,
      typeof plan?.plan.phaseStrategyAudit?.rollingPrepWeeks === "number"
        ? `rolling prep ${plan.plan.phaseStrategyAudit.rollingPrepWeeks} weeks`
        : null,
      typeof plan?.plan.phaseStrategyAudit?.handoffWeek === "number"
        ? `race build handoff week ${plan.plan.phaseStrategyAudit.handoffWeek}`
        : null,
      typeof plan?.plan.phaseStrategyAudit?.handoffWeek === "number" && current?.weekNumber != null
        ? current.weekNumber < plan.plan.phaseStrategyAudit.handoffWeek
          ? "currently before race build; use rolling fitness-building prep"
          : "currently inside race build; protect race-specific progression"
        : null,
      current?.trainingPhaseKey ? `current phase key ${current.trainingPhaseKey}` : null,
      current?.trainingPhaseGoal ? `phase goal ${current.trainingPhaseGoal}` : null,
      typeof readinessAudit?.transitionWeeks === "number"
        ? `readiness transition ${readinessAudit.transitionWeeks} weeks`
        : null,
      typeof readinessAudit?.qualityReadiness === "string"
        ? `quality readiness ${readinessAudit.qualityReadiness}`
        : null,
      typeof readinessAudit?.normalQualityStartsWeek === "number"
        ? `normal quality starts week ${readinessAudit.normalQualityStartsWeek}`
        : null,
      plan?.plan.availabilityStatus
        ? `availability ${plan.plan.availabilityStatus}`
        : null,
      current?.targetKm != null ? `current week target ${Math.round(current.targetKm)}km` : null,
      current?.longRunKm != null ? `long run target ${Math.round(current.longRunKm)}km` : null,
      current?.targetDurationMin != null
        ? `current week time target ${Math.round(current.targetDurationMin)}min`
        : null,
      current?.longRunDurationMin != null
        ? `long run time target ${Math.round(current.longRunDurationMin)}min`
        : null,
      current?.targetElevationGainM != null
        ? `weekly climbing target ${Math.round(current.targetElevationGainM)}m`
        : null,
    ].filter(Boolean);
    lines.push(
      `Book coaching contract: ${parts.join(", ")}. Stay inside this envelope and the current phase purpose unless adapting downward for recovery, injury, illness, travel, or life stress; for harder, larger, extra-quality, or peak-volume changes, use update_training/manage_races and regenerate.`,
    );
    if (plan?.plan.availabilityStatus === "constrained") {
      lines.push(
        "Availability contract: this plan is capped by the runner's available training days. Do not promise a full-load version of the goal unless they add days, move the race, lower ambition, or change the target.",
      );
    } else if (plan?.plan.availabilityStatus === "infeasible") {
      lines.push(
        "Availability contract: the current setup was rejected as infeasible. Do not claim a race-specific plan exists; help the runner change availability, race date, ambition, or goal distance.",
      );
    }
    const volumeAudit = plan?.plan.volumeSanityAudit;
    const rawVolume =
      typeof volumeAudit?.rawWeeklyVolumeKm === "number"
        ? volumeAudit.rawWeeklyVolumeKm
        : config?.weeklyVolumeRawKm;
    const planningVolume =
      typeof volumeAudit?.planningWeeklyVolumeKm === "number"
        ? volumeAudit.planningWeeklyVolumeKm
        : config?.reportedWeeklyVolumeKm;
    if (
      rawVolume != null &&
      planningVolume != null &&
      rawVolume > planningVolume + 1
    ) {
      lines.push(
        `Volume sanity contract: runner entered ${Math.round(rawVolume)}km/week; planning input is capped at ${Math.round(planningVolume)}km/week. Explain this plainly if asked, and do not treat them as a beginner.`,
      );
    }
  }

  const recovery = await buildRecoveryReadiness(userId, today).catch(() => null);
  if (recovery) {
    const bits = [
      `readiness ${recovery.readiness}`,
      recovery.severity ? `severity ${recovery.severity}` : null,
      `recommended ${recovery.recommendedAction}`,
      recovery.signals.length ? `signals: ${recovery.signals.join("; ")}` : null,
    ].filter(Boolean);
    lines.push(
      `Recovery contract: ${bits.join(", ")}. Do not cram missed work into several hard days; preserve hard/easy rhythm, skip lower-priority missed easy work, return gradually after illness/injury, and propose goal revision after a long layoff near race day. HR can be suppressed or distorted by fatigue/heat, so trust RPE and symptoms when they conflict with pace or HR.`,
    );
  }

  if (history) {
    lines.push("Recent training:", history);
  }

  if (recentDone.rows.length) {
    lines.push("Recently completed sessions (most recent first, actual data):");
    for (const r of recentDone.rows) {
      const km = numOrNull(r.act_distance_m);
      const pace = formatPace(numOrNull(r.act_pace_s_per_km));
      const iv = r.act_intervals;
      const maxHr = iv?.maxHr ?? r.act_max_hr;
      const quality =
        iv != null &&
        ((iv.hardLapCount ?? 0) >= 2 || (iv.hardZoneSecs ?? 0) >= 300);
      const parts = [
        km != null ? `${km.toFixed(1)}km` : null,
        r.act_moving_time_s != null
          ? `${Math.round(r.act_moving_time_s / 60)}min`
          : null,
        pace ? `avg ${pace}` : null,
        r.act_avg_hr != null ? `HR ${r.act_avg_hr}` : null,
        maxHr != null ? `max HR ${maxHr}` : null,
        quality ? "quality/interval session" : null,
      ].filter(Boolean);
      let line = `- ${ymd(r.workout_date)} (${r.workout_type ?? "run"}): ${parts.join(
        ", ",
      )}.`;
      if (r.coach_feedback) {
        line += ` Coach's note: ${r.coach_feedback}`;
      }
      lines.push(line);
    }
  }

  const w = wellness.rows[0];
  if (w) {
    const bits: string[] = [];
    if (w.ctl !== null) bits.push(`CTL ${Number(w.ctl).toFixed(0)}`);
    if (w.atl !== null) bits.push(`ATL ${Number(w.atl).toFixed(0)}`);
    if (w.form !== null) bits.push(`form ${Number(w.form).toFixed(0)}`);
    if (w.resting_hr !== null) bits.push(`resting HR ${w.resting_hr}`);
    if (bits.length) lines.push(`Current fitness: ${bits.join(", ")}.`);
  }

  if (config?.planMode === "flexible") {
    lines.push(
      "Plan mode: FLEXIBLE — the athlete is in a lighter stretch. Sessions are optional and easy, the volume/vert ramp is paused. Be supportive and low-pressure; don't push intensity or chase numbers. When they're ready to build again, you can offer to switch back to a structured plan.",
    );
  }

  const memoryLines = renderAthleteMemory(memory);
  if (memoryLines) {
    lines.push(
      "What I know about this athlete (durable facts — use them, don't re-ask):",
      memoryLines,
    );
  }

  const stateLines = summarizeDailyState(recentState);
  if (stateLines.length) {
    lines.push(
      "How the athlete has been feeling lately (from their own words — reference it, it makes them feel heard):",
      ...stateLines,
    );
  }

  // Race-day fuelling progression — so chat can speak to the gut-training target.
  // In-run carbs/hour only; the dietitian boundary lives in COACH_INSTRUCTIONS.
  if (config?.raceDate && config.targetDistance != null) {
    const raceKm =
      config.targetDistanceUnit === "mi"
        ? config.targetDistance * 1.609344
        : config.targetDistance;
    const gutMem = memory.find((m) => m.key === "gut_tolerance_carbs_per_hour");
    const gutN = gutMem ? Number.parseInt(gutMem.value, 10) : NaN;
    const fueling = computeFuelingTarget({
      raceDistanceKm: raceKm,
      targetRaceTimeMinutes: config.targetRaceTimeMinutes,
      weeksToRace: weeksToRace(config.raceDate, today),
      methodologyIsUltra: (config.targetSurface ?? "").includes("trail"),
      recentFuelingProse: recentState
        .map((s) => (s.fueling == null ? "" : String(s.fueling)))
        .filter(Boolean),
      gutToleranceMemoryCarbsPerHour: Number.isFinite(gutN) ? gutN : null,
    });
    if (fueling && raceKm >= 25) {
      lines.push(
        `Race-day fuelling target: ~${fueling.carbsPerHourMin}–${fueling.carbsPerHourMax} g carbs/hour on long runs (gut training toward race day). In-run carbs/hour only — meal plans / supplements are a dietitian's job.`,
      );
    }
  }

  // No-run windows the athlete is in or heading into (travel / illness / injury).
  const noRun = await getActiveNoRunWindows(userId, today).catch(() => []);
  if (noRun.length) {
    lines.push(
      "No-run windows (plan around these; don't read these days as missed):",
      ...noRun.map(
        (n) =>
          `- ${n.startDate} → ${n.endDate}${n.reasonKind ? ` [${n.reasonKind}]` : ""}${n.reason ? ` (${n.reason})` : ""}`,
      ),
    );
  }

  // Persona hints that shape tone + the missed-run read.
  const persona: string[] = [];
  if (config?.raceAmbition) persona.push(`ambition ${config.raceAmbition}`);
  if (config?.funVsCompetition) persona.push(`${config.funVsCompetition} mindset`);
  if (config?.allOrNothingRisk === true) {
    persona.push("all-or-nothing risk (easing beats pushing — pressure makes them quit)");
  }
  if (persona.length) lines.push(`Athlete disposition: ${persona.join(", ")}.`);

  // A fresh missed run? Pre-resolve the disposition deterministically and hand
  // the coach a FLAT instruction (never the scoring rules) so it acts right.
  const lastMiss = await pool.query<{ d: string; t: string | null }>(
    `SELECT workout_date::text AS d, workout_type AS t
     FROM training_plan_workouts
     WHERE user_id = $1 AND status = 'missed'
       AND COALESCE(workout_type, '') NOT IN ('rest', 'strength', 'mobility', 'cross')
       AND workout_date >= ($2::date - 7)
     ORDER BY workout_date DESC LIMIT 1`,
    [userId, today],
  );
  const miss = lastMiss.rows[0];
  // Suppress the nudge if a missed-run action was already taken recently, so the
  // coach doesn't keep re-raising the same miss every turn.
  const handledRecently = miss
    ? (
        await pool.query(
          `SELECT 1 FROM coach_actions
           WHERE user_id = $1 AND tool = 'handle_missed_run'
             AND created_at >= NOW() - INTERVAL '3 days'
           LIMIT 1`,
          [userId],
        )
      ).rowCount ?? 0
    : 0;
  if (miss && handledRecently === 0) {
    const d = await classifyMissedRunDisposition(userId, miss.d);
    if (d.confidence > 0) {
      const verb =
        d.recommendation === "delay_1_day"
          ? "they look ambitious — call handle_missed_run with disposition 'delay_1_day' to keep them on track"
          : d.recommendation === "ease_plan"
            ? "they look like they need a break — call handle_missed_run with disposition 'ease_plan' to offer easing"
            : "it's unclear — ask them warmly whether they'd rather make it up or ease off, and change nothing until they answer";
      lines.push(
        `MISSED RUN: ${miss.d} (${miss.t ?? "run"}) was missed. Read: ${verb}. Never guilt-trip.`,
      );
    }
  }

  // Injury guardrail reminder when there's a recent acute signal — unless an
  // ease/pause was already offered in the last 3 days (don't keep re-raising it).
  const recentInjury = recentState.some(
    (s) =>
      (s.injurySeverity === "moderate" || s.injurySeverity === "severe") &&
      addDaysUTC(s.date, 7) >= today,
  );
  const injuryHandledRecently = recentInjury
    ? (
        await pool.query(
          `SELECT 1 FROM coach_actions
           WHERE user_id = $1 AND tool = 'ease_or_pause_plan'
             AND created_at >= NOW() - INTERVAL '3 days'
           LIMIT 1`,
          [userId],
        )
      ).rowCount ?? 0
    : 0;
  if (recentInjury && injuryHandledRecently === 0) {
    lines.push(
      "INJURY GUARDRAIL: the athlete flagged acute pain recently. If they raise it, offer to ease or pause (ease_or_pause_plan) and recommend a physiotherapist — never diagnose or prescribe rehab.",
    );
  }

  lines.push(`Today is ${today}.`);

  return lines.join("\n");
}
