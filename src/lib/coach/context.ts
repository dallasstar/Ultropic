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
import { todayInTimeZone } from "@/lib/time";
import { getPlanWeeks } from "@/lib/training-plans/macro-store";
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

  lines.push(
    `Athlete: ${profile?.name ?? "the runner"} (based in Singapore / Southeast Asia).`,
  );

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
      `Race calendar — ${items.join("; ")}. A = goal race (drives the plan), B = sharpen & race, C = hard session / fun run. Plan tailoring for B/C is not live yet.`,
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

  if (weeks.length > 0) {
    const current = weeks.find(
      (w) => today >= w.startDate && today <= addDaysUTC(w.startDate, 6),
    );
    const parts = [`Periodization: week ${current?.weekNumber ?? "?"} of ${weeks.length}`];
    if (current?.phase) parts.push(`${current.phase} phase`);
    if (current?.targetKm != null) parts.push(`target ${Math.round(current.targetKm)}km`);
    if (current?.longRunKm != null) {
      parts.push(`long run ${Math.round(current.longRunKm)}km`);
    }
    lines.push(`${parts.join(", ")}.`);
    if (current?.focus) {
      lines.push(`This week's focus: ${current.focus}`);
    }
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

  lines.push(`Today is ${today}.`);

  return lines.join("\n");
}
