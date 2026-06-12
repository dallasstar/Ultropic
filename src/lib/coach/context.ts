import { formatPace } from "@/lib/coach/session-format";
import { pool } from "@/lib/db";
import {
  getTrainingConfigurationByUserId,
  getUserProfileByUserId,
} from "@/lib/dashboard/user-settings";
import type { ActivityIntervals } from "@/lib/intervals/activity-detail";
import { todayInTimeZone } from "@/lib/time";
import { getPlanWeeks } from "@/lib/training-plans/macro-store";
import { buildAthleteHistorySummary } from "@/lib/training-plans/history-summary";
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

/**
 * Compact, token-bounded snapshot of the athlete for the coach's system
 * prompt: who they are, their goal, the week ahead, recent training, and
 * current fitness/recovery.
 */
export async function buildCoachContext(userId: string): Promise<string> {
  const [profile, config, plan, history, wellness, weeks, recentDone] =
    await Promise.all([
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
    ]);

  const today = todayInTimeZone(profile?.timezone);

  const lines: string[] = [];

  lines.push(
    `Athlete: ${profile?.name ?? "the runner"} (based in Singapore / Southeast Asia, trains in heat and humidity).`,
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

  lines.push(`Today is ${today}.`);

  return lines.join("\n");
}
