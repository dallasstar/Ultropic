import { pool } from "@/lib/db";

type ActivityRow = {
  start_date: string | Date;
  type: string | null;
  distance_m: string | number | null;
  moving_time_s: number | null;
  total_elevation_gain_m: string | number | null;
  average_heartrate: number | null;
  average_pace_s_per_km: string | number | null;
};

type WellnessRow = {
  ctl: string | number | null;
  atl: string | number | null;
  form: string | number | null;
  resting_hr: number | null;
  hrv: string | number | null;
};

const HISTORY_DAYS = 56; // 8 weeks

function num(value: string | number | null): number | null {
  if (value === null) {
    return null;
  }
  const parsed = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toDateString(value: string | Date) {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value;
}

function formatPace(secondsPerKm: number) {
  const minutes = Math.floor(secondsPerKm / 60);
  const seconds = Math.round(secondsPerKm % 60);
  return `${minutes}:${seconds.toString().padStart(2, "0")}/km`;
}

function weekIndex(dateString: string, today: Date) {
  const date = new Date(`${dateString}T00:00:00.000Z`);
  const diffDays = Math.floor(
    (today.getTime() - date.getTime()) / 86_400_000,
  );
  return Math.floor(diffDays / 7); // 0 = current 7 days, 1 = previous, ...
}

/**
 * Build a compact, token-bounded summary of the athlete's recent training for
 * use as plan-generation context. Returns null when there is no history yet.
 */
export async function buildAthleteHistorySummary(
  userId: string,
): Promise<string | null> {
  const [activitiesResult, fitnessResult, recoveryResult] = await Promise.all([
    pool.query<ActivityRow>(
      `SELECT start_date, type, distance_m, moving_time_s,
              total_elevation_gain_m, average_heartrate, average_pace_s_per_km
       FROM intervals_activities
       WHERE user_id = $1 AND start_date >= CURRENT_DATE - $2::int
       ORDER BY start_date DESC`,
      [userId, HISTORY_DAYS],
    ),
    pool.query<WellnessRow>(
      `SELECT ctl, atl, form, resting_hr, hrv
       FROM intervals_wellness
       WHERE user_id = $1 AND ctl IS NOT NULL
       ORDER BY date DESC
       LIMIT 1`,
      [userId],
    ),
    pool.query<WellnessRow>(
      `SELECT ctl, atl, form, resting_hr, hrv
       FROM intervals_wellness
       WHERE user_id = $1 AND resting_hr IS NOT NULL
       ORDER BY date DESC
       LIMIT 1`,
      [userId],
    ),
  ]);

  const activities = activitiesResult.rows;
  const fitness = fitnessResult.rows[0] ?? null;
  const recovery = recoveryResult.rows[0] ?? null;

  if (activities.length === 0 && !fitness && !recovery) {
    return null;
  }

  const today = new Date();
  const weeklyKm = new Map<number, number>();
  let longestRunKm = 0;
  let paceSum = 0;
  let paceCount = 0;
  let hrSum = 0;
  let hrCount = 0;

  for (const row of activities) {
    const distanceKm = (num(row.distance_m) ?? 0) / 1000;
    const week = weekIndex(toDateString(row.start_date), today);
    if (week >= 0 && week < 8) {
      weeklyKm.set(week, (weeklyKm.get(week) ?? 0) + distanceKm);
    }
    if (distanceKm > longestRunKm) {
      longestRunKm = distanceKm;
    }
    const pace = num(row.average_pace_s_per_km);
    if (pace && pace > 0) {
      paceSum += pace;
      paceCount += 1;
    }
    if (row.average_heartrate) {
      hrSum += row.average_heartrate;
      hrCount += 1;
    }
  }

  const lines: string[] = [];

  lines.push(`Sessions in the last 8 weeks: ${activities.length}.`);

  const recentWeeks = [0, 1, 2, 3]
    .map((week) => `${(weeklyKm.get(week) ?? 0).toFixed(1)}km`)
    .reverse();
  if (weeklyKm.size > 0) {
    lines.push(
      `Weekly distance (oldest to newest, last 4 weeks): ${recentWeeks.join(
        ", ",
      )}.`,
    );
  }

  if (longestRunKm > 0) {
    lines.push(`Longest recent run: ${longestRunKm.toFixed(1)}km.`);
  }
  if (paceCount > 0) {
    lines.push(`Typical pace across sessions: ${formatPace(paceSum / paceCount)}.`);
  }
  if (hrCount > 0) {
    lines.push(`Average heart rate across sessions: ${Math.round(hrSum / hrCount)} bpm.`);
  }

  if (fitness) {
    const ctl = num(fitness.ctl);
    const atl = num(fitness.atl);
    const form = num(fitness.form);
    const parts: string[] = [];
    if (ctl !== null) parts.push(`fitness/CTL ${ctl.toFixed(0)}`);
    if (atl !== null) parts.push(`fatigue/ATL ${atl.toFixed(0)}`);
    if (form !== null) parts.push(`form ${form.toFixed(0)}`);
    if (parts.length) {
      lines.push(`Current load: ${parts.join(", ")}.`);
    }
  }

  if (recovery) {
    const rhr = recovery.resting_hr;
    const hrv = num(recovery.hrv);
    const parts: string[] = [];
    if (rhr !== null) parts.push(`resting HR ${rhr} bpm`);
    if (hrv !== null) parts.push(`HRV ${hrv.toFixed(0)}`);
    if (parts.length) {
      lines.push(`Recent recovery: ${parts.join(", ")}.`);
    }
  }

  return lines.join("\n");
}
