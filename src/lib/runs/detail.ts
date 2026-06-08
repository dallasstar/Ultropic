import { formatPace } from "@/lib/coach/session-format";
import { stripCitations } from "@/lib/coach/strip-citations";
import { pool } from "@/lib/db";
import {
  fetchAndStoreActivityIntervals,
  intervalsNeedFetch,
  type ActivityIntervals,
  type ActivityLap,
} from "@/lib/intervals/activity-detail";
import type { WorkoutSegment, WorkoutStatus } from "@/lib/training-plans/store";

// Day/session detail: the prescription (when it's a plan day) alongside the
// actual recorded run (when there is one). Reachable two ways — by plan workout
// (future/missed/completed days) and by activity (self-directed runs) — both of
// which assemble into this one shape and render with the same component.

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
  elevationGainM: number | null;
  decoupling: number | null;
  hardZoneSecs: number | null;
  isManual: boolean;
  rpe: number | null;
  note: string | null;
  laps: ActivityLap[];
};

export type RunDetailPlanned = {
  workoutId: string;
  typeLabel: string;
  description: string;
  targetPace: string | null;
  hrZone: number | null;
  targetElevationGainM: number | null;
  structure: WorkoutSegment[];
  coachRationale: string | null;
  coachFeedback: string | null;
};

export type RunDetailView = {
  date: string;
  title: string;
  status: WorkoutStatus | null;
  workoutId: string | null;
  activityId: string | null;
  planned: RunDetailPlanned | null;
  actual: RunDetailActual | null;
};

// Shared row shape for both queries — planned (w_*) and actual (a_*) columns,
// plus a canonical view_date and the plan status.
type DetailRow = {
  view_date: string | Date;
  status: WorkoutStatus | null;
  w_id: string | null;
  workout_type: string | null;
  description: string | null;
  target_pace_min_s_per_km: number | null;
  target_pace_max_s_per_km: number | null;
  target_hr_zone: number | null;
  target_elevation_gain_m: number | null;
  structure: WorkoutSegment[] | null;
  coach_rationale: string | null;
  coach_feedback: string | null;
  a_id: string | null;
  a_start_date: string | Date | null;
  a_type: string | null;
  a_name: string | null;
  distance_m: string | null;
  moving_time_s: number | null;
  average_pace_s_per_km: string | null;
  average_heartrate: number | null;
  max_heartrate: number | null;
  total_elevation_gain_m: string | null;
  decoupling: string | null;
  icu_training_load: number | null;
  intervals: ActivityIntervals | null;
  a_source: string | null;
  rpe: number | null;
  notes: string | null;
};

const PLANNED_COLS = `w.id AS w_id, w.workout_type, w.description,
  w.target_pace_min_s_per_km, w.target_pace_max_s_per_km, w.target_hr_zone,
  w.target_elevation_gain_m, w.structure, w.coach_rationale,
  w.coach_feedback, w.status`;
const ACTUAL_COLS = `a.id AS a_id, a.start_date AS a_start_date, a.type AS a_type,
  a.name AS a_name, a.distance_m, a.moving_time_s, a.average_pace_s_per_km,
  a.average_heartrate, a.max_heartrate, a.total_elevation_gain_m,
  a.decoupling, a.icu_training_load, a.intervals,
  a.source AS a_source, a.rpe, a.notes`;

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

function assemble(row: DetailRow, intervals: ActivityIntervals | null): RunDetailView {
  const planned: RunDetailPlanned | null = row.w_id
    ? {
        workoutId: row.w_id,
        typeLabel: typeLabel(row.workout_type),
        description: row.description ?? "",
        targetPace:
          row.target_pace_min_s_per_km && row.target_pace_max_s_per_km
            ? `${formatPace(row.target_pace_min_s_per_km)}–${formatPace(row.target_pace_max_s_per_km)}`
            : formatPace(
                row.target_pace_min_s_per_km ?? row.target_pace_max_s_per_km,
              ),
        hrZone: row.target_hr_zone,
        targetElevationGainM: row.target_elevation_gain_m,
        structure: Array.isArray(row.structure) ? row.structure : [],
        coachRationale: row.coach_rationale
          ? stripCitations(row.coach_rationale)
          : null,
        coachFeedback: row.coach_feedback
          ? stripCitations(row.coach_feedback)
          : null,
      }
    : null;

  const distanceM = num(row.distance_m);
  const actual: RunDetailActual | null = row.a_id
    ? {
        date: row.a_start_date ? ymd(row.a_start_date) : ymd(row.view_date),
        type: row.a_type,
        name: row.a_name,
        distanceKm: distanceM === null ? null : distanceM / 1000,
        durationMin:
          row.moving_time_s === null
            ? null
            : Math.round(row.moving_time_s / 60),
        avgPace: formatPace(num(row.average_pace_s_per_km)),
        avgHr: row.average_heartrate,
        maxHr: intervals?.maxHr ?? row.max_heartrate,
        load: row.icu_training_load,
        elevationGainM: num(row.total_elevation_gain_m),
        decoupling: num(row.decoupling) ?? intervals?.decoupling ?? null,
        hardZoneSecs: intervals?.hardZoneSecs ?? null,
        isManual: row.a_source === "manual",
        rpe: row.rpe,
        note: row.notes,
        laps: Array.isArray(intervals?.laps) ? intervals.laps : [],
      }
    : null;

  return {
    date: ymd(row.view_date),
    title: planned ? planned.typeLabel : row.a_name || "Run",
    status: row.status ?? null,
    workoutId: row.w_id,
    activityId: row.a_id,
    planned,
    actual,
  };
}

async function maybeFetchIntervals(
  userId: string,
  row: DetailRow,
  fetchIfMissing: boolean,
): Promise<ActivityIntervals | null> {
  let intervals = row.intervals;
  if (
    fetchIfMissing &&
    row.a_id &&
    row.a_source !== "manual" &&
    intervalsNeedFetch(intervals)
  ) {
    try {
      intervals = await fetchAndStoreActivityIntervals(userId, row.a_id);
    } catch {
      // keep whatever (if anything) was stored; panel falls back to aggregates
    }
  }
  return intervals;
}

/**
 * Detail keyed by a plan workout — works for future, missed and completed days
 * (the prescription is always present; the actual run only when completed).
 */
export async function buildWorkoutDetail(
  userId: string,
  workoutId: string,
  opts?: { fetchIfMissing?: boolean },
): Promise<RunDetailView | null> {
  const result = await pool.query<DetailRow>(
    `SELECT w.workout_date AS view_date, ${PLANNED_COLS}, ${ACTUAL_COLS}
     FROM training_plan_workouts w
     LEFT JOIN intervals_activities a ON a.id = w.completed_activity_id
     WHERE w.id = $1 AND w.user_id = $2
     LIMIT 1`,
    [workoutId, userId],
  );
  if (result.rowCount === 0) {
    return null;
  }
  const row = result.rows[0];
  const intervals = await maybeFetchIntervals(
    userId,
    row,
    opts?.fetchIfMissing ?? false,
  );
  return assemble(row, intervals);
}

/**
 * Detail keyed by an activity — for self-directed runs. The prescription is
 * filled in only if the activity happens to be matched to a plan day.
 */
export async function buildRunDetail(
  userId: string,
  activityId: string,
  opts?: { fetchIfMissing?: boolean },
): Promise<RunDetailView | null> {
  const result = await pool.query<DetailRow>(
    `SELECT a.start_date AS view_date, ${PLANNED_COLS}, ${ACTUAL_COLS}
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
  const intervals = await maybeFetchIntervals(
    userId,
    row,
    opts?.fetchIfMissing ?? false,
  );
  return assemble(row, intervals);
}
