import { formatPace } from "@/lib/coach/session-format";
import { pool } from "@/lib/db";
import type { ActivityIntervals } from "@/lib/intervals/activity-detail";

type ActivityRow = {
  start_date: string | Date;
  type: string | null;
  distance_m: string | number | null;
  moving_time_s: number | null;
  total_elevation_gain_m: string | number | null;
  average_heartrate: number | null;
  max_heartrate: number | null;
  average_pace_s_per_km: string | number | null;
  intervals: ActivityIntervals | null;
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
              total_elevation_gain_m, average_heartrate, max_heartrate,
              average_pace_s_per_km, intervals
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

  // Pre-compute per-activity figures + thresholds used to classify intensity.
  const records = activities.map((row) => ({
    row,
    distanceKm: (num(row.distance_m) ?? 0) / 1000,
    paceSPerKm: num(row.average_pace_s_per_km),
    maxHr: row.max_heartrate,
    elevationGainM: num(row.total_elevation_gain_m) ?? 0,
    iv: row.intervals,
  }));

  // Athlete's observed peak HR (noise-filtered) → relative hard-effort cutoff,
  // used only when an activity has no parsed interval detail.
  const plausibleMaxHrs = records
    .map((r) => r.maxHr)
    .filter((h): h is number => h != null && h >= 120 && h <= 215);
  const observedMaxHr = plausibleMaxHrs.length
    ? Math.max(...plausibleMaxHrs)
    : null;
  // Long run = clearly longer than this athlete's typical session.
  const distances = records
    .map((r) => r.distanceKm)
    .filter((d) => d > 0)
    .sort((a, b) => a - b);
  const medianDistance = distances.length
    ? distances[Math.floor(distances.length / 2)]
    : 0;
  const longThresholdKm = Math.max(12, medianDistance * 1.5);

  const weeklyKm = new Map<number, number>();
  const weeklyVert = new Map<number, number>();
  let longestRunKm = 0;
  let easyCount = 0;
  let qualityCount = 0;
  let longCount = 0;
  let easyPaceSum = 0;
  let easyPaceCount = 0;
  let easyHrSum = 0;
  let easyHrCount = 0;

  for (const r of records) {
    const week = weekIndex(toDateString(r.row.start_date), today);
    if (week >= 0 && week < 8) {
      weeklyKm.set(week, (weeklyKm.get(week) ?? 0) + r.distanceKm);
      weeklyVert.set(week, (weeklyVert.get(week) ?? 0) + r.elevationGainM);
    }
    if (r.distanceKm > longestRunKm) {
      longestRunKm = r.distanceKm;
    }

    // Prefer the parsed interval detail (reliable); otherwise fall back to a
    // relative max-HR cutoff. Pace alone is too noisy to call "hard".
    const isQuality = r.iv
      ? (r.iv.hardZoneSecs ?? 0) >= 300 || r.iv.hardLapCount >= 2
      : r.maxHr != null &&
        observedMaxHr != null &&
        r.maxHr >= 0.9 * observedMaxHr;
    const isLong = !isQuality && r.distanceKm >= longThresholdKm;

    if (isQuality) {
      qualityCount += 1;
    } else if (isLong) {
      longCount += 1;
    } else {
      easyCount += 1;
      if (r.paceSPerKm && r.paceSPerKm > 0) {
        easyPaceSum += r.paceSPerKm;
        easyPaceCount += 1;
      }
      if (r.row.average_heartrate) {
        easyHrSum += r.row.average_heartrate;
        easyHrCount += 1;
      }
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

  const avgWeeklyVert = Math.round(
    [0, 1, 2, 3].reduce((s, w) => s + (weeklyVert.get(w) ?? 0), 0) / 4,
  );
  if (avgWeeklyVert > 0) {
    lines.push(
      `Recent weekly elevation gain: ~${avgWeeklyVert} m/week (current vertical baseline).`,
    );
  }

  lines.push(
    `Session mix: ${easyCount} easy, ${qualityCount} quality/interval, ${longCount} long.`,
  );
  if (easyPaceCount > 0) {
    const easyPace = formatPace(easyPaceSum / easyPaceCount);
    if (easyPace) {
      lines.push(`Easy-run pace averages ${easyPace}.`);
    }
  }
  if (easyHrCount > 0) {
    lines.push(`Easy-run average HR ${Math.round(easyHrSum / easyHrCount)} bpm.`);
  }
  if (qualityCount > 0) {
    lines.push(
      "The athlete is doing structured/quality work — plan and adjust for real intensity, not just weekly volume.",
    );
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

/**
 * The athlete's recent weekly running volume in km, as a single number for the
 * deterministic volume ramp's starting point. Trailing 28 days ÷ 4 — a stable
 * baseline that smooths over a light or heavy single week. Returns null when
 * there's no recent running to anchor to.
 */
export async function getRecentWeeklyVolumeKm(
  userId: string,
): Promise<number | null> {
  const result = await pool.query<{ total_m: string | null }>(
    `SELECT SUM(distance_m) AS total_m
     FROM intervals_activities
     WHERE user_id = $1
       AND start_date >= CURRENT_DATE - 28
       AND distance_m IS NOT NULL`,
    [userId],
  );
  const totalM = num(result.rows[0]?.total_m ?? null);
  if (totalM == null || totalM <= 0) return null;
  return totalM / 1000 / 4;
}

/**
 * Longest recent run in km. Used only as a readiness guard for the first macro
 * long run when real activity history exists.
 */
export async function getRecentLongRunKm(
  userId: string,
): Promise<number | null> {
  const result = await pool.query<{ longest_m: string | null }>(
    `SELECT MAX(distance_m) AS longest_m
     FROM intervals_activities
     WHERE user_id = $1
       AND start_date >= CURRENT_DATE - $2::int
       AND distance_m IS NOT NULL`,
    [userId, HISTORY_DAYS],
  );
  const longestM = num(result.rows[0]?.longest_m ?? null);
  if (longestM == null || longestM <= 0) return null;
  return longestM / 1000;
}

/**
 * Recent weekly time on feet in minutes. Trailing 28 days ÷ 4, matching the
 * distance baseline used by the deterministic volume ramp.
 */
export async function getRecentWeeklyDurationMin(
  userId: string,
): Promise<number | null> {
  const result = await pool.query<{ total_s: string | null }>(
    `SELECT SUM(moving_time_s) AS total_s
     FROM intervals_activities
     WHERE user_id = $1
       AND start_date >= CURRENT_DATE - 28
       AND moving_time_s IS NOT NULL`,
    [userId],
  );
  const totalS = num(result.rows[0]?.total_s ?? null);
  if (totalS == null || totalS <= 0) return null;
  return Math.round(totalS / 60 / 4);
}
