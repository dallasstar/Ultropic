import { pool } from "@/lib/db";
import { requireIntervalsConfig } from "@/lib/intervals/config";
import { getValidAccessToken } from "@/lib/intervals/connections";

// Compact, parsed per-rep + HR-zone summary of ONE activity's interval
// breakdown, stored on intervals_activities.intervals (migration 016). The
// activity LIST sync only stores aggregates (avg pace, total distance, avg HR),
// which average a hard interval session down to "aerobic". This module reads the
// activity DETAIL (GET /activity/{id}?intervals=true) so the coach can see the
// actual structure — work reps, recoveries, max HR, time in high HR zones.

// Bump when the parsed shape changes so callers re-fetch stale rows.
export const INTERVALS_PARSER_VERSION = 1;

export type ActivityLap = {
  label: string | null;
  /** Raw Intervals.icu type, e.g. "WORK" | "RECOVERY". */
  type: string | null;
  /** Derived: a hard/work rep (vs warm-up / recovery / cooldown). */
  work: boolean;
  distanceM: number | null;
  movingTimeS: number | null;
  paceSPerKm: number | null;
  avgHr: number | null;
  maxHr: number | null;
};

export type ActivityIntervals = {
  v: number;
  laps: ActivityLap[];
  /** Seconds in each HR zone, low → high (length varies by athlete config). */
  hrZoneSecs: number[] | null;
  maxHr: number | null;
  /** Count of derived work reps. */
  repCount: number;
  /** Pace range across work reps (seconds per km). */
  workPaceMinSPerKm: number | null;
  workPaceMaxSPerKm: number | null;
  /** Seconds spent in the top two HR zones (a high-intensity proxy). */
  hardZoneSecs: number | null;
};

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

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

/** Prefer distance/time (unit-unambiguous); fall back to m/s speed → s/km. */
function lapPaceSPerKm(
  distanceM: number | null,
  movingTimeS: number | null,
  averageSpeed: unknown,
): number | null {
  if (distanceM && distanceM > 0 && movingTimeS && movingTimeS > 0) {
    return movingTimeS / (distanceM / 1000);
  }
  const speed = toNumber(averageSpeed); // Intervals stores speed in m/s
  if (speed && speed > 0) {
    return 1000 / speed;
  }
  return null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * HR-zone seconds may arrive as a plain number array ([120, 600, ...]) or as an
 * array of objects ([{ secs: 120 }, ...]). Normalise to a number array.
 */
function parseHrZoneSecs(value: unknown): number[] | null {
  const arr = asArray(value);
  if (arr.length === 0) {
    return null;
  }
  const secs = arr.map((entry) => {
    if (typeof entry === "number") {
      return Number.isFinite(entry) ? entry : 0;
    }
    if (entry && typeof entry === "object") {
      const rec = entry as Record<string, unknown>;
      return (
        toNumber(rec.secs) ??
        toNumber(rec.seconds) ??
        toNumber(rec.time) ??
        toNumber(rec.value) ??
        0
      );
    }
    return 0;
  });
  return secs.some((s) => s > 0) ? secs : null;
}

/**
 * Pure parser over the raw `?intervals=true` activity payload. Defensive across
 * key-name variants so it survives undocumented response differences; anything
 * it can't read degrades to null and the caller falls back to averages.
 */
export function parseActivityIntervals(
  payload: Record<string, unknown>,
): ActivityIntervals {
  const rawLaps = (() => {
    for (const key of ["icu_intervals", "intervals", "laps"] as const) {
      const arr = asArray(payload[key]);
      if (arr.length) {
        return arr;
      }
    }
    return [];
  })();

  const laps: ActivityLap[] = rawLaps
    .filter((l): l is Record<string, unknown> => Boolean(l) && typeof l === "object")
    .map((l) => {
      const distanceM = toNumber(l.distance ?? l.distance_m);
      const movingTimeS = toInt(l.moving_time ?? l.movingTime ?? l.elapsed_time);
      const type = firstString(l.type, l.intensity_type, l.category);
      const isRecovery = type ? /rest|recover|warm|cool/i.test(type) : false;
      const isWork = type ? /work|interval|active|hard|effort/i.test(type) : false;
      return {
        label: firstString(l.label, l.name),
        type,
        // Trust Intervals' WORK/RECOVERY tag. Untyped laps (e.g. plain 1km
        // auto-splits of a steady run) are NOT treated as reps, so we never
        // manufacture structure where there is none.
        work: isWork || (type != null && !isRecovery),
        distanceM,
        movingTimeS,
        paceSPerKm: lapPaceSPerKm(distanceM, movingTimeS, l.average_speed),
        avgHr: toInt(l.average_heartrate ?? l.avg_hr ?? l.icu_average_hr),
        maxHr: toInt(l.max_heartrate ?? l.icu_max_hr),
      };
    });

  const workLaps = laps.filter((l) => l.work);
  const workPaces = workLaps
    .map((l) => l.paceSPerKm)
    .filter((p): p is number => p != null && p > 0);
  const workPaceMinSPerKm = workPaces.length ? Math.min(...workPaces) : null;
  const workPaceMaxSPerKm = workPaces.length ? Math.max(...workPaces) : null;

  // HR-specific keys only — icu_zone_times is power-zone time (ambiguous), so
  // we don't fall back to it and risk mislabeling intensity.
  const hrZoneSecs = parseHrZoneSecs(
    payload.icu_hr_zone_times ?? payload.hr_zone_times,
  );
  const hardZoneSecs = hrZoneSecs
    ? hrZoneSecs.slice(-2).reduce((sum, s) => sum + s, 0)
    : null;

  const lapMaxHr = laps.reduce<number | null>((max, l) => {
    if (l.maxHr == null) return max;
    return max == null ? l.maxHr : Math.max(max, l.maxHr);
  }, null);
  const maxHr = toInt(payload.max_heartrate ?? payload.icu_max_hr) ?? lapMaxHr;

  return {
    v: INTERVALS_PARSER_VERSION,
    laps,
    hrZoneSecs,
    maxHr,
    repCount: workLaps.length,
    workPaceMinSPerKm,
    workPaceMaxSPerKm,
    hardZoneSecs,
  };
}

/** Returns true when an activity's stored intervals should be (re)fetched. */
export function intervalsNeedFetch(stored: unknown): boolean {
  if (!stored || typeof stored !== "object") {
    return true;
  }
  const v = (stored as { v?: unknown }).v;
  return typeof v !== "number" || v < INTERVALS_PARSER_VERSION;
}

/**
 * Fetch the raw `?intervals=true` detail payload for one activity. Returns null
 * when Intervals isn't linked or the request fails (caller degrades to
 * aggregates). Kept separate from parsing/storage so a debug endpoint can
 * inspect the raw shape.
 */
export async function fetchActivityIntervalsRaw(
  userId: string,
  activityId: string,
): Promise<Record<string, unknown> | null> {
  const config = requireIntervalsConfig();
  const accessToken = await getValidAccessToken(userId);
  if (!accessToken) {
    return null;
  }

  const url = `${config.apiBaseUrl}/activity/${encodeURIComponent(
    activityId,
  )}?intervals=true`;

  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
    });
  } catch {
    return null;
  }

  if (!response.ok) {
    // 401/403 (scope) / 404 / 5xx — give up quietly; averages still apply.
    return null;
  }

  const payload = (await response.json().catch(() => null)) as
    | Record<string, unknown>
    | null;
  if (!payload || typeof payload !== "object") {
    return null;
  }
  return payload;
}

/**
 * Fetch the per-rep / HR-zone breakdown for one activity and store it on the
 * row. Bounded by the caller (feedback runs ≤5/pass). Returns the parsed
 * summary, or null when the detail can't be fetched (caller falls back to
 * aggregates — the feature degrades gracefully, never breaks).
 */
export async function fetchAndStoreActivityIntervals(
  userId: string,
  activityId: string,
): Promise<ActivityIntervals | null> {
  const payload = await fetchActivityIntervalsRaw(userId, activityId);
  if (!payload) {
    return null;
  }

  // TEMP staging diagnostic to pin undocumented field names — logs only the
  // SHAPE (key names + counts), never values/PII. Remove after pinning on
  // staging. Read with: render logs --resources <srv> --text "[intervals-diag]"
  try {
    const firstInterval = asArray(
      payload.icu_intervals ?? payload.intervals ?? payload.laps,
    )[0];
    const intervalKeys =
      firstInterval && typeof firstInterval === "object"
        ? Object.keys(firstInterval as Record<string, unknown>)
        : [];
    console.warn(
      "[intervals-diag]",
      JSON.stringify({
        topLevelKeys: Object.keys(payload).filter((k) =>
          /interval|zone|hr|heart|max|type|lap/i.test(k),
        ),
        intervalCount: asArray(
          payload.icu_intervals ?? payload.intervals ?? payload.laps,
        ).length,
        intervalKeys,
        hasHrZoneTimes: Boolean(
          payload.icu_hr_zone_times ?? payload.hr_zone_times,
        ),
      }),
    );
  } catch {
    // diagnostic only — never let it affect the fetch
  }

  const parsed = parseActivityIntervals(payload);

  await pool.query(
    `UPDATE intervals_activities
     SET intervals = $1::jsonb, updated_at = NOW()
     WHERE id = $2 AND user_id = $3`,
    [JSON.stringify(parsed), activityId, userId],
  );

  return parsed;
}
