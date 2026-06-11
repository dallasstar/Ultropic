import { formatPace } from "@/lib/coach/session-format";
import { stripCitations } from "@/lib/coach/strip-citations";
import { pool } from "@/lib/db";
import type { ActivityLap } from "@/lib/intervals/activity-detail";
import { matchStartToRoute } from "@/lib/routes/match-activity";
import { loadSessionActual, type SessionActual } from "@/lib/runs/sessions";
import type { WorkoutSegment, WorkoutStatus } from "@/lib/training-plans/store";

// Day/session detail: the prescription (when it's a plan day) alongside the
// actual recorded run (when there is one). Reachable two ways — by plan workout
// (future/missed/completed days) and by activity (self-directed runs) — both of
// which assemble into this one shape and render with the same component. The
// actual side is built from loadSessionActual, so an accidental stop/restart
// recorded as several activities shows as one merged session (`parts` > 1).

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
  /** How many activities make up this session (>1 = a stop/restart, merged). */
  parts: number;
  /** Curated route the run's start point sits on, when one matches. */
  likelyRoute: string | null;
  laps: ActivityLap[];
};

export type RunDetailPlanned = {
  workoutId: string;
  type: string | null;
  typeLabel: string;
  description: string;
  plannedDistanceKm: number | null;
  plannedDurationMin: number | null;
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

// Planned (w_*) columns + the anchor activity id, plus a canonical view_date and
// the plan status. The actual run is loaded separately (session-aware).
type DetailRow = {
  view_date: string | Date;
  status: WorkoutStatus | null;
  a_id: string | null;
  w_id: string | null;
  workout_type: string | null;
  description: string | null;
  planned_distance_km: string | null;
  planned_duration_min: number | null;
  target_pace_min_s_per_km: number | null;
  target_pace_max_s_per_km: number | null;
  target_hr_zone: number | null;
  target_elevation_gain_m: number | null;
  structure: WorkoutSegment[] | null;
  coach_rationale: string | null;
  coach_feedback: string | null;
};

const PLANNED_COLS = `w.id AS w_id, w.workout_type, w.description,
  w.planned_distance_km, w.planned_duration_min,
  w.target_pace_min_s_per_km, w.target_pace_max_s_per_km, w.target_hr_zone,
  w.target_elevation_gain_m, w.structure, w.coach_rationale,
  w.coach_feedback, w.status`;

function ymd(value: string | Date): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value;
}

function typeLabel(type: string | null): string {
  if (!type) return "Session";
  return type.charAt(0).toUpperCase() + type.slice(1);
}

function toActual(s: SessionActual | null): RunDetailActual | null {
  if (!s) return null;
  return {
    date: s.date,
    type: s.type,
    name: s.name,
    distanceKm: s.distanceM === null ? null : s.distanceM / 1000,
    durationMin: s.movingTimeS === null ? null : Math.round(s.movingTimeS / 60),
    avgPace: formatPace(s.avgPaceSPerKm),
    avgHr: s.avgHr,
    maxHr: s.maxHr,
    load: s.load,
    elevationGainM: s.elevationGainM,
    decoupling: s.decoupling,
    hardZoneSecs: s.hardZoneSecs,
    isManual: s.isManual,
    rpe: s.rpe,
    note: s.note,
    parts: s.fragmentCount,
    likelyRoute: s.startLatLon ? matchStartToRoute(s.startLatLon) : null,
    laps: Array.isArray(s.intervals?.laps) ? s.intervals.laps : [],
  };
}

function assemble(row: DetailRow, actual: RunDetailActual | null): RunDetailView {
  const planned: RunDetailPlanned | null = row.w_id
    ? {
        workoutId: row.w_id,
        type: row.workout_type,
        typeLabel: typeLabel(row.workout_type),
        description: row.description ?? "",
        plannedDistanceKm:
          row.planned_distance_km === null
            ? null
            : Number.parseFloat(row.planned_distance_km) || null,
        plannedDurationMin: row.planned_duration_min,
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

  return {
    date: ymd(row.view_date),
    title: planned ? planned.typeLabel : actual?.name || "Run",
    status: row.status ?? null,
    workoutId: row.w_id,
    activityId: row.a_id,
    planned,
    actual,
  };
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
    `SELECT w.workout_date AS view_date, w.completed_activity_id AS a_id, ${PLANNED_COLS}
     FROM training_plan_workouts w
     WHERE w.id = $1 AND w.user_id = $2
     LIMIT 1`,
    [workoutId, userId],
  );
  if (result.rowCount === 0) {
    return null;
  }
  const row = result.rows[0];
  const actual = row.a_id
    ? toActual(await loadSessionActual(userId, row.a_id, opts))
    : null;
  return assemble(row, actual);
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
    `SELECT a.start_date AS view_date, a.id AS a_id, ${PLANNED_COLS}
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
  const actual = toActual(await loadSessionActual(userId, activityId, opts));
  return assemble(row, actual);
}
