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
export const INTERVALS_PARSER_VERSION = 4;

export type ActivityLap = {
  label: string | null;
  /** Intervals.icu's own WORK/RECOVERY tag — a hint only; often unreliable
   * (it tags warm-ups and jog recoveries "WORK"), so logic must not trust it. */
  type: string | null;
  distanceM: number | null;
  movingTimeS: number | null;
  paceSPerKm: number | null;
  avgHr: number | null;
  maxHr: number | null;
  /** Cumulative ascent in the lap (m) — the honest "why this split was slow". */
  elevationGainM: number | null;
  /** Net average grade (%) for the lap (can be negative). */
  gradient: number | null;
  /** Grade-adjusted pace (s/km) — effort normalised for the climb. */
  gapSPerKm: number | null;
};

export type ActivityIntervals = {
  v: number;
  /** Per-lap splits (warm-up, reps, recoveries) for the coach to interpret. */
  laps: ActivityLap[];
  /** Seconds in each HR zone, low → high (length varies by athlete config). */
  hrZoneSecs: number[] | null;
  maxHr: number | null;
  /** Seconds in the hardest third of HR zones (a high-intensity proxy). */
  hardZoneSecs: number | null;
  /** Data-driven count of notably fast laps — an intensity hint, not a rep count. */
  hardLapCount: number;
  /** Aerobic decoupling % (Pa:HR drift) for the whole run — durability marker. */
  decoupling: number | null;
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

const MIN_LAP_SECONDS = 5; // drop sub-5s detection artifacts

function median(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

// Intervals stores GAP as a speed (m/s), like average_speed; convert to s/km.
// Defensive: if a value comes through already as a pace (≥12), keep it.
function gapToPaceSPerKm(value: unknown): number | null {
  const v = toNumber(value);
  if (v === null || v <= 0) return null;
  return v < 12 ? 1000 / v : v;
}

/**
 * Pure parser over the raw `?intervals=true` activity payload. Defensive across
 * key-name variants so it survives undocumented response differences; anything
 * it can't read degrades to null and the caller falls back to averages. Does NOT
 * try to label work vs recovery — Intervals' tag is unreliable — it delivers
 * clean splits + intensity signals and lets the coach interpret the structure.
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
      return {
        label: firstString(l.label, l.name),
        type: firstString(l.type, l.intensity_type, l.category),
        distanceM,
        movingTimeS,
        paceSPerKm: lapPaceSPerKm(distanceM, movingTimeS, l.average_speed),
        avgHr: toInt(l.average_heartrate ?? l.avg_hr ?? l.icu_average_hr),
        maxHr: toInt(l.max_heartrate ?? l.icu_max_hr),
        elevationGainM: toNumber(
          l.total_elevation_gain ?? l.elevation_gain ?? l.icu_elevation_gain,
        ),
        gradient: toNumber(l.average_gradient ?? l.gradient),
        gapSPerKm: gapToPaceSPerKm(l.gap ?? l.gap_speed),
      };
    })
    // Drop sub-5s blips so detection artifacts don't clutter the breakdown.
    .filter((l) => (l.movingTimeS ?? 0) >= MIN_LAP_SECONDS);

  // Intensity hint only: laps clearly quicker than this session's typical lap.
  // (Intervals' WORK tag is unreliable, so we never count reps from it; the
  // coach reads the real splits and this is just a secondary signal for the
  // history summary, which has no LLM to interpret structure.)
  const paces = laps
    .map((l) => l.paceSPerKm)
    .filter((p): p is number => p != null && p > 0);
  const medianPace = median(paces);
  const hardLapCount =
    medianPace != null
      ? laps.filter(
          (l) => l.paceSPerKm != null && l.paceSPerKm <= medianPace * 0.92,
        ).length
      : 0;

  // HR-specific keys only — icu_zone_times is power-zone time (ambiguous), so
  // we don't fall back to it and risk mislabeling intensity.
  const hrZoneSecs = parseHrZoneSecs(
    payload.icu_hr_zone_times ?? payload.hr_zone_times,
  );
  // Sum the hardest third of the configured zones (top 3 of 7, top 2 of 5, …).
  const hardZoneSecs = hrZoneSecs
    ? hrZoneSecs
        .slice(-Math.max(1, Math.ceil(hrZoneSecs.length / 3)))
        .reduce((sum, s) => sum + s, 0)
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
    hardZoneSecs,
    hardLapCount,
    decoupling: toNumber(payload.decoupling),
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
 * aggregates). Kept separate from parsing/storage for testability.
 */
async function fetchActivityIntervalsRaw(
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

  const parsed = parseActivityIntervals(payload);

  await pool.query(
    `UPDATE intervals_activities
     SET intervals = $1::jsonb,
         decoupling = COALESCE($4, decoupling),
         updated_at = NOW()
     WHERE id = $2 AND user_id = $3`,
    [JSON.stringify(parsed), activityId, userId, parsed.decoupling],
  );

  return parsed;
}
