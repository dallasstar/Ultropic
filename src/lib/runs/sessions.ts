import { pool } from "@/lib/db";
import {
  fetchAndStoreActivityIntervals,
  intervalsNeedFetch,
  type ActivityIntervals,
  type ActivityLap,
} from "@/lib/intervals/activity-detail";

// Split session-grouping. An accidental stop-then-restart records ONE prescribed
// session as two (or more) activities — the mirror of a double (a double is two
// separate sessions we keep apart; a split is one session in several files we
// merge). The discriminator is the END→START gap between consecutive same-day
// runs: a true end = start_time + elapsed_time (elapsed, not moving — it's
// wall-clock and includes pauses). A small gap means the watch was restarted
// mid-session; hours apart means a genuine double.
//
// Grouping is non-destructive and computed at read time. A single-fragment day
// (>99% of days) returns exactly the activity's own data, so the common path is
// unchanged. Detection is conservative (no auto-merge of runs that aren't
// clearly contiguous); a manual merge/split override is a future addition.

export const SPLIT_GAP_MINUTES = 10;

export type SessionActual = {
  /** The representative fragment (longest leg) — what plan matching links to. */
  primaryId: string;
  /** How many activities make up this session (1 = a normal single run). */
  fragmentCount: number;
  date: string;
  type: string | null;
  name: string | null;
  isManual: boolean;
  rpe: number | null;
  note: string | null;
  distanceM: number | null;
  movingTimeS: number | null;
  elapsedTimeS: number | null;
  elevationGainM: number | null;
  avgPaceSPerKm: number | null;
  avgHr: number | null;
  maxHr: number | null;
  load: number | null;
  decoupling: number | null;
  hardZoneSecs: number | null;
  /** GPS start of the session's first fragment, when the payload carries it. */
  startLatLon: [number, number] | null;
  /** Merged per-lap breakdown across all fragments (re-labelled 1..n). */
  intervals: ActivityIntervals | null;
};

type FragmentRow = {
  id: string;
  start_date: string | Date;
  start_time: Date | string | null;
  elapsed_time_s: number | null;
  moving_time_s: number | null;
  distance_m: string | null;
  total_elevation_gain_m: string | null;
  average_heartrate: number | null;
  max_heartrate: number | null;
  average_pace_s_per_km: string | null;
  icu_training_load: number | null;
  decoupling: string | null;
  type: string | null;
  name: string | null;
  source: string | null;
  rpe: number | null;
  notes: string | null;
  intervals: ActivityIntervals | null;
  raw: Record<string, unknown> | null;
};

const FRAG_COLS = `id, start_date, start_time, elapsed_time_s, moving_time_s,
  distance_m, total_elevation_gain_m, average_heartrate, max_heartrate,
  average_pace_s_per_km, icu_training_load, decoupling, type, name, source,
  rpe, notes, intervals, raw`;

// Start coordinates from the synced payload — defensive across the key shapes
// Intervals/Strava-style exports use. Null when the payload carries none
// (manual logs, privacy-zoned starts); everything downstream degrades.
function extractStartLatLon(
  raw: Record<string, unknown> | null,
): [number, number] | null {
  if (!raw || typeof raw !== "object") return null;
  const toNum = (v: unknown): number | null => {
    const n = typeof v === "number" ? v : Number.parseFloat(String(v));
    return Number.isFinite(n) ? n : null;
  };
  const fromPair = (v: unknown): [number, number] | null => {
    if (!Array.isArray(v) || v.length < 2) return null;
    const lat = toNum(v[0]);
    const lon = toNum(v[1]);
    return lat !== null && lon !== null ? [lat, lon] : null;
  };
  const pair = fromPair(raw.start_latlng) ?? fromPair(raw.start_position);
  if (pair) return pair;
  const lat = toNum(raw.start_lat) ?? toNum(raw.start_position_lat) ?? toNum(raw.lat);
  const lon =
    toNum(raw.start_lng) ?? toNum(raw.start_position_long) ?? toNum(raw.lng);
  return lat !== null && lon !== null ? [lat, lon] : null;
}

function num(value: string | number | null): number | null {
  if (value === null) return null;
  const n = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

function ymd(value: string | Date): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value;
}

export function toStartMs(value: Date | string | null): number | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  const t = d.getTime();
  return Number.isNaN(t) ? null : t;
}

/**
 * Split a day's runs into sessions: consecutive runs whose end→start gap is
 * within SPLIT_GAP_MINUTES form one session; everything else is its own. Runs
 * with no start time can't be placed adjacently, so each is its own session.
 * Pure + generic so the week view can reuse it on lightweight rows.
 */
export function groupFragments<T>(
  items: T[],
  getStartMs: (t: T) => number | null,
  getElapsedS: (t: T) => number | null,
): T[][] {
  const timed = items
    .map((t) => ({ t, s: getStartMs(t) }))
    .filter((x): x is { t: T; s: number } => x.s !== null)
    .sort((a, b) => a.s - b.s);
  const untimed = items.filter((t) => getStartMs(t) === null);

  const sessions: T[][] = [];
  let cur: T[] = [];
  let end: number | null = null;
  for (const { t, s } of timed) {
    const e = s + (getElapsedS(t) ?? 0) * 1000;
    // Sorted ascending, so s ≥ prior starts; a small (or negative, i.e.
    // overlapping) gap means the same session.
    if (cur.length && end !== null && s - end <= SPLIT_GAP_MINUTES * 60_000) {
      cur.push(t);
      end = Math.max(end, e);
    } else {
      if (cur.length) sessions.push(cur);
      cur = [t];
      end = e;
    }
  }
  if (cur.length) sessions.push(cur);
  for (const t of untimed) sessions.push([t]);
  return sessions;
}

async function loadDayFragments(
  userId: string,
  activityId: string,
): Promise<FragmentRow[]> {
  // ±1 day around the anchor, not just its date: a stop/restart that crosses
  // midnight (end 23:58, restart 00:03) lands on two dates and would never
  // merge with a same-date-only load. The gap grouping still separates
  // anything that isn't contiguous, so the wider window changes nothing else.
  const res = await pool.query<FragmentRow>(
    `WITH anchor AS (
       SELECT start_date AS anchor_date FROM intervals_activities
       WHERE id = $2 AND user_id = $1
     )
     SELECT ${FRAG_COLS} FROM intervals_activities, anchor
     WHERE user_id = $1
       AND start_date BETWEEN anchor.anchor_date - 1 AND anchor.anchor_date + 1
       AND (type IS NULL OR type ILIKE '%run%')`,
    [userId, activityId],
  );
  return res.rows;
}

function pickPrimary(session: FragmentRow[]): FragmentRow {
  return [...session].sort(
    (a, b) =>
      (num(b.distance_m) ?? 0) - (num(a.distance_m) ?? 0) ||
      (b.moving_time_s ?? 0) - (a.moving_time_s ?? 0),
  )[0];
}

function aggregate(ordered: FragmentRow[], primary: FragmentRow): SessionActual {
  const single = ordered.length === 1;

  let distanceM = 0;
  let movingTimeS = 0;
  let elapsedTimeS = 0;
  let elevationGainM = 0;
  let load = 0;
  let hardZone = 0;
  let hrWeighted = 0;
  let hrTime = 0;
  let maxHr: number | null = null;
  let hasDist = false;
  let hasMoving = false;
  let hasElapsed = false;
  let hasElev = false;
  let hasLoad = false;
  let hasHard = false;
  const laps: ActivityLap[] = [];

  for (const f of ordered) {
    const d = num(f.distance_m);
    if (d !== null) {
      distanceM += d;
      hasDist = true;
    }
    if (f.moving_time_s !== null) {
      movingTimeS += f.moving_time_s;
      hasMoving = true;
    }
    if (f.elapsed_time_s !== null) {
      elapsedTimeS += f.elapsed_time_s;
      hasElapsed = true;
    }
    const el = num(f.total_elevation_gain_m);
    if (el !== null) {
      elevationGainM += el;
      hasElev = true;
    }
    const fMax = f.intervals?.maxHr ?? f.max_heartrate;
    if (fMax !== null) maxHr = maxHr === null ? fMax : Math.max(maxHr, fMax);
    if (f.average_heartrate !== null && f.moving_time_s) {
      hrWeighted += f.average_heartrate * f.moving_time_s;
      hrTime += f.moving_time_s;
    }
    if (f.icu_training_load !== null) {
      load += f.icu_training_load;
      hasLoad = true;
    }
    if (f.intervals?.hardZoneSecs != null) {
      hardZone += f.intervals.hardZoneSecs;
      hasHard = true;
    }
    if (f.intervals?.laps?.length) laps.push(...f.intervals.laps);
  }

  const dM = hasDist ? distanceM : null;
  const mt = hasMoving ? movingTimeS : null;
  const avgPace = single
    ? num(primary.average_pace_s_per_km)
    : dM && dM > 0 && mt
      ? mt / (dM / 1000)
      : num(primary.average_pace_s_per_km);
  const avgHr =
    hrTime > 0 ? Math.round(hrWeighted / hrTime) : primary.average_heartrate;
  const decoupling =
    num(primary.decoupling) ?? primary.intervals?.decoupling ?? null;

  let intervals: ActivityIntervals | null;
  if (single) {
    intervals = primary.intervals;
  } else if (laps.length) {
    intervals = {
      v: primary.intervals?.v ?? 0,
      laps: laps.map((l, i) => ({ ...l, label: String(i + 1) })),
      hrZoneSecs: null,
      maxHr,
      hardZoneSecs: hasHard ? hardZone : null,
      hardLapCount: ordered.reduce(
        (n, f) => n + (f.intervals?.hardLapCount ?? 0),
        0,
      ),
      decoupling,
    };
  } else {
    intervals = null;
  }

  return {
    primaryId: primary.id,
    fragmentCount: ordered.length,
    startLatLon: extractStartLatLon(ordered[0].raw),
    date: ymd(primary.start_date),
    type: primary.type,
    name: primary.name,
    isManual: primary.source === "manual",
    rpe: primary.rpe,
    note: primary.notes,
    distanceM: dM,
    movingTimeS: mt,
    elapsedTimeS: hasElapsed ? elapsedTimeS : null,
    elevationGainM: hasElev ? elevationGainM : null,
    avgPaceSPerKm: avgPace,
    avgHr,
    maxHr,
    load: hasLoad ? load : null,
    decoupling,
    hardZoneSecs: hasHard ? hardZone : null,
    intervals,
  };
}

/**
 * Aggregated actual for the SESSION that `activityId` belongs to — merging an
 * accidental stop/restart back into one run (summed distance/time/vert,
 * concatenated laps), so adherence/feedback judge the whole session, not a
 * single fragment. For a normal single run this returns that run unchanged.
 * Ownership-checked (via the day query); returns null if the activity isn't the
 * user's. Lazily fetches each fragment's per-lap detail when missing (synced
 * only; best-effort).
 */
export async function loadSessionActual(
  userId: string,
  activityId: string,
  opts?: { fetchIfMissing?: boolean },
): Promise<SessionActual | null> {
  const frags = await loadDayFragments(userId, activityId);
  if (frags.length === 0) return null;
  const sessions = groupFragments(
    frags,
    (f) => toStartMs(f.start_time),
    (f) => f.elapsed_time_s ?? f.moving_time_s,
  );
  const session = sessions.find((s) => s.some((f) => f.id === activityId));
  if (!session) return null;

  if (opts?.fetchIfMissing) {
    for (const f of session) {
      if (f.source !== "manual" && intervalsNeedFetch(f.intervals)) {
        try {
          f.intervals = await fetchAndStoreActivityIntervals(userId, f.id);
        } catch {
          // keep whatever is stored; aggregation degrades to averages
        }
      }
    }
  }

  const ordered = [...session].sort(
    (a, b) => (toStartMs(a.start_time) ?? Infinity) - (toStartMs(b.start_time) ?? Infinity),
  );
  return aggregate(ordered, pickPrimary(session));
}
