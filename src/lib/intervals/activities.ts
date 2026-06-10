import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { pool } from "@/lib/db";
import { requireIntervalsConfig } from "@/lib/intervals/config";
import {
  getConnectionByUserId,
  getValidAccessToken,
} from "@/lib/intervals/connections";
import { shiftDays, todayInTimeZone } from "@/lib/time";

type RawActivity = Record<string, unknown>;

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function toInt(value: unknown): number | null {
  const num = toNumber(value);
  return num === null ? null : Math.round(num);
}

function normalizeActivity(raw: RawActivity) {
  const id = raw.id != null ? String(raw.id) : null;
  if (!id) {
    return null;
  }

  const startLocal =
    typeof raw.start_date_local === "string"
      ? raw.start_date_local
      : typeof raw.start_date === "string"
        ? raw.start_date
        : null;
  if (!startLocal) {
    return null;
  }

  const distanceM = toNumber(raw.distance);
  const movingTimeS = toInt(raw.moving_time);
  const averagePaceSPerKm =
    distanceM && distanceM > 0 && movingTimeS
      ? movingTimeS / (distanceM / 1000)
      : null;

  // Full start datetime + wall-clock elapsed → a run's true end (start +
  // elapsed). The end→start gap to the next run distinguishes an accidental
  // stop/restart (one session) from a genuine double. Elapsed (not moving)
  // includes pauses, so it reflects real wall-clock time off the watch.
  const startTime = new Date(startLocal);
  const elapsedTimeS = toInt(raw.elapsed_time) ?? movingTimeS;

  return {
    id,
    startDate: startLocal.slice(0, 10),
    startTime: Number.isNaN(startTime.getTime()) ? null : startTime.toISOString(),
    elapsedTimeS,
    type: typeof raw.type === "string" ? raw.type : null,
    name: typeof raw.name === "string" ? raw.name : null,
    distanceM,
    movingTimeS,
    totalElevationGainM: toNumber(raw.total_elevation_gain ?? raw.icu_elevation_gain),
    averageHeartrate: toInt(raw.average_heartrate ?? raw.icu_average_hr),
    maxHeartrate: toInt(raw.max_heartrate ?? raw.icu_max_hr),
    averagePaceSPerKm,
    icuTrainingLoad: toInt(raw.icu_training_load),
    decoupling: toNumber(raw.decoupling),
    raw,
  };
}

async function getContext(userId: string) {
  const config = requireIntervalsConfig();
  const [accessToken, connection] = await Promise.all([
    getValidAccessToken(userId),
    getConnectionByUserId(userId),
  ]);

  if (!accessToken || !connection) {
    throw new Error("Intervals.icu is not linked.");
  }

  return {
    accessToken,
    athleteId: connection.athleteId,
    apiBaseUrl: config.apiBaseUrl,
  };
}

/**
 * Fetch the athlete's recent activities and upsert them into
 * intervals_activities. Idempotent on the Intervals activity id, so it is safe
 * to re-run on every sync. Returns the number of activities stored.
 */
export async function syncActivities(
  userId: string,
  options?: { sinceDays?: number },
) {
  const sinceDays = options?.sinceDays ?? 90;
  const [{ accessToken, athleteId, apiBaseUrl }, tz] = await Promise.all([
    getContext(userId),
    getUserTimezone(userId),
  ]);

  // Window in the athlete's LOCAL dates — Intervals filters oldest/newest on
  // the activity's local date. Deriving these from the UTC clock broke Singapore
  // mornings (UTC+8): between 00:00 and 08:00 SGT, newest=<UTC date> was the
  // local *yesterday*, so a run recorded that morning didn't sync until the
  // afternoon. Pad newest forward so travel to a nearby zone can't clip either.
  const today = todayInTimeZone(tz);
  const url = `${apiBaseUrl}/athlete/${encodeURIComponent(
    athleteId,
  )}/activities?oldest=${shiftDays(today, -sinceDays)}&newest=${shiftDays(today, 2)}`;

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(
      `Intervals activities fetch failed (${response.status})${
        text ? `: ${text.slice(0, 200)}` : ""
      }`,
    );
  }

  const payload = (await response.json().catch(() => null)) as
    | RawActivity[]
    | null;
  const activities = Array.isArray(payload) ? payload : [];

  let stored = 0;
  for (const raw of activities) {
    const activity = normalizeActivity(raw);
    if (!activity) {
      continue;
    }

    await pool.query(
      `INSERT INTO intervals_activities (
         id, user_id, athlete_id, start_date, start_time, elapsed_time_s,
         type, name, distance_m, moving_time_s, total_elevation_gain_m,
         average_heartrate, max_heartrate, average_pace_s_per_km,
         icu_training_load, decoupling, source, raw, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
         'intervals', $17::jsonb, NOW()
       )
       ON CONFLICT (user_id, id) DO UPDATE SET
         athlete_id = EXCLUDED.athlete_id,
         start_date = EXCLUDED.start_date,
         start_time = EXCLUDED.start_time,
         elapsed_time_s = EXCLUDED.elapsed_time_s,
         type = EXCLUDED.type,
         name = EXCLUDED.name,
         distance_m = EXCLUDED.distance_m,
         moving_time_s = EXCLUDED.moving_time_s,
         total_elevation_gain_m = EXCLUDED.total_elevation_gain_m,
         average_heartrate = EXCLUDED.average_heartrate,
         max_heartrate = EXCLUDED.max_heartrate,
         average_pace_s_per_km = EXCLUDED.average_pace_s_per_km,
         icu_training_load = EXCLUDED.icu_training_load,
         decoupling = COALESCE(EXCLUDED.decoupling, intervals_activities.decoupling),
         source = 'intervals',
         raw = EXCLUDED.raw,
         updated_at = NOW()`,
      [
        activity.id,
        userId,
        athleteId,
        activity.startDate,
        activity.startTime,
        activity.elapsedTimeS,
        activity.type,
        activity.name,
        activity.distanceM,
        activity.movingTimeS,
        activity.totalElevationGainM,
        activity.averageHeartrate,
        activity.maxHeartrate,
        activity.averagePaceSPerKm,
        activity.icuTrainingLoad,
        activity.decoupling,
        JSON.stringify(activity.raw),
      ],
    );
    stored += 1;
  }

  return stored;
}
