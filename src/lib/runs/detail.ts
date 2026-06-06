import { formatPace } from "@/lib/coach/session-format";
import { pool } from "@/lib/db";
import {
  fetchAndStoreActivityIntervals,
  intervalsNeedFetch,
  type ActivityIntervals,
  type ActivityLap,
} from "@/lib/intervals/activity-detail";
import type { WorkoutSegment } from "@/lib/training-plans/store";

// Planned-vs-actual detail for ONE run, keyed by the Intervals.icu activity so
// it works for both plan workouts and self-directed runs. `planned` is present
// only when the activity is matched to a plan day.

export type RunDetailActual = {
  date: string;
  type: string | null;
  name: string | null;
  distanceKm: number | null;
  durationMin: number | null;
  avgPace: string | null;
  avgHr: number | null;
  maxHr: number | null;
  load: number | null;
  hardZoneSecs: number | null;
  laps: ActivityLap[];
};

export type RunDetailPlanned = {
  workoutId: string;
  typeLabel: string;
  description: string;
  targetPace: string | null;
  hrZone: number | null;
  structure: WorkoutSegment[];
  coachFeedback: string | null;
};

export type RunDetailView = {
  activityId: string;
  actual: RunDetailActual;
  planned: RunDetailPlanned | null;
};

type Row = {
  id: string;
  start_date: string | Date;
  type: string | null;
  name: string | null;
  distance_m: string | null;
  moving_time_s: number | null;
  average_pace_s_per_km: string | null;
  average_heartrate: number | null;
  max_heartrate: number | null;
  icu_training_load: number | null;
  intervals: ActivityIntervals | null;
  w_id: string | null;
  w_type: string | null;
  w_description: string | null;
  w_pace_min: number | null;
  w_pace_max: number | null;
  w_hr_zone: number | null;
  w_structure: WorkoutSegment[] | null;
  w_feedback: string | null;
};

function num(value: string | number | null): number | null {
  if (value === null) return null;
  const n = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

function ymd(value: string | Date): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value;
}

function typeLabel(type: string | null): string {
  if (!type) return "Session";
  return type.charAt(0).toUpperCase() + type.slice(1);
}

/**
 * Build the planned-vs-actual detail for one run. Ownership-checked; returns
 * null if the activity isn't the user's. When `fetchIfMissing` is set, lazily
 * pulls + stores the per-lap breakdown if it isn't cached yet (use on the
 * dedicated page; skip it on hot render paths to keep them fast).
 */
export async function buildRunDetail(
  userId: string,
  activityId: string,
  opts?: { fetchIfMissing?: boolean },
): Promise<RunDetailView | null> {
  const result = await pool.query<Row>(
    `SELECT a.id, a.start_date, a.type, a.name,
            a.distance_m, a.moving_time_s, a.average_pace_s_per_km,
            a.average_heartrate, a.max_heartrate, a.icu_training_load,
            a.intervals,
            w.id AS w_id, w.workout_type AS w_type, w.description AS w_description,
            w.target_pace_min_s_per_km AS w_pace_min,
            w.target_pace_max_s_per_km AS w_pace_max,
            w.target_hr_zone AS w_hr_zone, w.structure AS w_structure,
            w.coach_feedback AS w_feedback
     FROM intervals_activities a
     LEFT JOIN training_plan_workouts w
       ON w.completed_activity_id = a.id AND w.user_id = a.user_id
     WHERE a.id = $1 AND a.user_id = $2
     LIMIT 1`,
    [activityId, userId],
  );
  if (result.rowCount === 0) {
    return null;
  }
  const row = result.rows[0];

  let intervals = row.intervals;
  if (opts?.fetchIfMissing && intervalsNeedFetch(intervals)) {
    try {
      intervals = await fetchAndStoreActivityIntervals(userId, activityId);
    } catch {
      // keep whatever (if anything) was stored; panel falls back to aggregates
    }
  }

  const distanceM = num(row.distance_m);
  const actual: RunDetailActual = {
    date: ymd(row.start_date),
    type: row.type,
    name: row.name,
    distanceKm: distanceM === null ? null : distanceM / 1000,
    durationMin:
      row.moving_time_s === null ? null : Math.round(row.moving_time_s / 60),
    avgPace: formatPace(num(row.average_pace_s_per_km)),
    avgHr: row.average_heartrate,
    maxHr: intervals?.maxHr ?? row.max_heartrate,
    load: row.icu_training_load,
    hardZoneSecs: intervals?.hardZoneSecs ?? null,
    laps: Array.isArray(intervals?.laps) ? intervals.laps : [],
  };

  const planned: RunDetailPlanned | null = row.w_id
    ? {
        workoutId: row.w_id,
        typeLabel: typeLabel(row.w_type),
        description: row.w_description ?? "",
        targetPace:
          row.w_pace_min && row.w_pace_max
            ? `${formatPace(row.w_pace_min)}–${formatPace(row.w_pace_max)}`
            : formatPace(row.w_pace_min ?? row.w_pace_max),
        hrZone: row.w_hr_zone,
        structure: Array.isArray(row.w_structure) ? row.w_structure : [],
        coachFeedback: row.w_feedback,
      }
    : null;

  return { activityId: row.id, actual, planned };
}
