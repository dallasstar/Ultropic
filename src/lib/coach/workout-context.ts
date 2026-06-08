import {
  formatPace,
  renderActualIntervals,
  renderPlannedStructure,
} from "@/lib/coach/session-format";
import { pool } from "@/lib/db";
import {
  fetchAndStoreActivityIntervals,
  intervalsNeedFetch,
  type ActivityIntervals,
} from "@/lib/intervals/activity-detail";
import type { WorkoutSegment } from "@/lib/training-plans/store";

// Compact planned-vs-actual snapshot of ONE workout, used to focus the coach
// when the athlete asks about a specific run. Mirrors the shape in
// training-plans/feedback.ts (shared renderers in coach/session-format.ts).

type Row = {
  workout_date: string | Date;
  description: string;
  workout_type: string | null;
  status: string;
  planned_distance_km: string | null;
  planned_duration_min: number | null;
  target_pace_min_s_per_km: number | null;
  target_pace_max_s_per_km: number | null;
  target_hr_zone: number | null;
  planned_elev: number | null;
  structure: WorkoutSegment[] | null;
  coach_feedback: string | null;
  act_id: string | null;
  act_distance_m: string | null;
  act_moving_time_s: number | null;
  act_avg_hr: number | null;
  act_max_hr: number | null;
  act_pace_s_per_km: string | null;
  act_load: number | null;
  act_intervals: ActivityIntervals | null;
  act_source: string | null;
  act_rpe: number | null;
  act_notes: string | null;
};

function num(value: string | number | null): number | null {
  if (value === null) return null;
  const n = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

function ymd(date: string | Date): string {
  return date instanceof Date ? date.toISOString().slice(0, 10) : date;
}

/**
 * Build a focused context block for a single workout, ownership-checked.
 * Returns null if the workout isn't found or isn't the user's (the caller then
 * simply omits the block and the chat proceeds as general coaching).
 */
export async function buildWorkoutContext(
  userId: string,
  workoutId: string,
): Promise<string | null> {
  const result = await pool.query<Row>(
    `SELECT w.workout_date, w.description, w.workout_type, w.status,
            w.planned_distance_km, w.planned_duration_min,
            w.target_pace_min_s_per_km, w.target_pace_max_s_per_km,
            w.target_hr_zone, w.target_elevation_gain_m AS planned_elev,
            w.coach_feedback, w.structure,
            w.completed_activity_id AS act_id,
            a.distance_m AS act_distance_m,
            a.moving_time_s AS act_moving_time_s,
            a.average_heartrate AS act_avg_hr,
            a.max_heartrate AS act_max_hr,
            a.average_pace_s_per_km AS act_pace_s_per_km,
            a.icu_training_load AS act_load,
            a.intervals AS act_intervals,
            a.source AS act_source, a.rpe AS act_rpe, a.notes AS act_notes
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

  const plannedDist = num(row.planned_distance_km);
  const targetPace =
    row.target_pace_min_s_per_km && row.target_pace_max_s_per_km
      ? `${formatPace(row.target_pace_min_s_per_km)}–${formatPace(row.target_pace_max_s_per_km)}`
      : formatPace(row.target_pace_min_s_per_km ?? row.target_pace_max_s_per_km);
  const actualDist = num(row.act_distance_m);
  const actualKm = actualDist === null ? null : actualDist / 1000;
  const actualPace = formatPace(num(row.act_pace_s_per_km));

  // Lazily fetch the per-lap breakdown when the athlete asks about a completed
  // run that doesn't have it yet (e.g. an older run fed back before we stored
  // intervals). Best-effort — never let it break the chat; falls back to
  // averages. Once stored, the version guard skips the re-fetch.
  let iv = row.act_intervals;
  if (
    row.act_id &&
    row.status === "completed" &&
    row.act_source !== "manual" &&
    intervalsNeedFetch(iv)
  ) {
    try {
      iv = await fetchAndStoreActivityIntervals(userId, row.act_id);
    } catch {
      // keep averages
    }
  }

  const plannedStructure = renderPlannedStructure(row.structure);
  const actualIntervals = renderActualIntervals(iv);
  const maxHr = iv?.maxHr ?? row.act_max_hr;

  const lines = [
    `The athlete is asking about this specific session (date ${ymd(
      row.workout_date,
    )}, status: ${row.status}):`,
    "Planned:",
    `- Type: ${row.workout_type ?? "run"}`,
    `- Description: ${row.description}`,
    plannedDist != null ? `- Planned distance: ${plannedDist} km` : "",
    row.planned_duration_min != null
      ? `- Planned duration: ${row.planned_duration_min} min`
      : "",
    targetPace ? `- Target pace: ${targetPace}` : "",
    row.target_hr_zone != null ? `- Target HR zone: ${row.target_hr_zone}` : "",
    row.planned_elev != null
      ? `- Target elevation gain: ~${row.planned_elev} m`
      : "",
    ...(plannedStructure.length ? plannedStructure : []),
  ];

  const hasActual =
    actualKm != null ||
    row.act_moving_time_s != null ||
    actualPace !== null ||
    row.act_avg_hr != null;
  if (hasActual) {
    lines.push(
      "What the athlete actually did:",
      actualKm != null ? `- Distance: ${actualKm.toFixed(2)} km` : "",
      row.act_moving_time_s != null
        ? `- Moving time: ${Math.round(row.act_moving_time_s / 60)} min`
        : "",
      actualPace ? `- Average pace (whole session): ${actualPace}` : "",
      row.act_avg_hr != null ? `- Average HR: ${row.act_avg_hr} bpm` : "",
      maxHr != null && actualIntervals.length === 0
        ? `- Max HR: ${maxHr} bpm`
        : "",
      row.act_load != null ? `- Training load: ${row.act_load}` : "",
      row.act_rpe != null
        ? `- Perceived effort (RPE): ${row.act_rpe}/10`
        : "",
      row.act_notes ? `- Athlete's note: ${row.act_notes}` : "",
      row.act_source === "manual"
        ? "- (Logged manually — no device data, so treat these as approximate.)"
        : "",
      ...(actualIntervals.length ? actualIntervals : []),
    );
  } else {
    lines.push("(Not yet completed.)");
  }

  if (row.coach_feedback) {
    lines.push(
      "",
      `Feedback already given to the athlete on this run: ${row.coach_feedback}`,
    );
  }

  return lines.filter((l) => l !== "").join("\n");
}

type ActivityRow = {
  start_date: string | Date;
  name: string | null;
  act_distance_m: string | null;
  act_moving_time_s: number | null;
  act_avg_hr: number | null;
  act_max_hr: number | null;
  act_pace_s_per_km: string | null;
  act_load: number | null;
  act_intervals: ActivityIntervals | null;
  act_source: string | null;
  act_rpe: number | null;
  act_notes: string | null;
  w_description: string | null;
  w_type: string | null;
  w_pace_min: number | null;
  w_pace_max: number | null;
  w_hr_zone: number | null;
  w_structure: WorkoutSegment[] | null;
  w_feedback: string | null;
};

/**
 * Focused context for a self-directed run (keyed by activity). Mirrors
 * buildWorkoutContext but actual-first; includes the prescription only if the
 * run happens to be matched to a plan day. Ownership-checked; lazy-fetches the
 * per-rep breakdown. Returns null if the activity isn't the user's.
 */
export async function buildActivityContext(
  userId: string,
  activityId: string,
): Promise<string | null> {
  const result = await pool.query<ActivityRow>(
    `SELECT a.start_date, a.name,
            a.distance_m AS act_distance_m, a.moving_time_s AS act_moving_time_s,
            a.average_heartrate AS act_avg_hr, a.max_heartrate AS act_max_hr,
            a.average_pace_s_per_km AS act_pace_s_per_km,
            a.icu_training_load AS act_load, a.intervals AS act_intervals,
            a.source AS act_source, a.rpe AS act_rpe, a.notes AS act_notes,
            w.description AS w_description, w.workout_type AS w_type,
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

  let iv = row.act_intervals;
  if (row.act_source !== "manual" && intervalsNeedFetch(iv)) {
    try {
      iv = await fetchAndStoreActivityIntervals(userId, activityId);
    } catch {
      // keep averages
    }
  }

  const actualDist = num(row.act_distance_m);
  const actualKm = actualDist === null ? null : actualDist / 1000;
  const actualPace = formatPace(num(row.act_pace_s_per_km));
  const maxHr = iv?.maxHr ?? row.act_max_hr;
  const actualIntervals = renderActualIntervals(iv);
  const plannedStructure = renderPlannedStructure(row.w_structure);

  const lines: string[] = [
    `The athlete is asking about this run (date ${ymd(row.start_date)}${
      row.w_description
        ? ""
        : ", a self-directed run that wasn't part of the plan"
    }):`,
  ];

  if (row.w_description) {
    const targetPace =
      row.w_pace_min && row.w_pace_max
        ? `${formatPace(row.w_pace_min)}–${formatPace(row.w_pace_max)}`
        : formatPace(row.w_pace_min ?? row.w_pace_max);
    lines.push(
      "Planned:",
      `- Type: ${row.w_type ?? "run"}`,
      `- Description: ${row.w_description}`,
      targetPace ? `- Target pace: ${targetPace}` : "",
      row.w_hr_zone != null ? `- Target HR zone: ${row.w_hr_zone}` : "",
      ...(plannedStructure.length ? plannedStructure : []),
    );
  }

  lines.push(
    "What the athlete actually did:",
    row.name ? `- Title: ${row.name}` : "",
    actualKm != null ? `- Distance: ${actualKm.toFixed(2)} km` : "",
    row.act_moving_time_s != null
      ? `- Moving time: ${Math.round(row.act_moving_time_s / 60)} min`
      : "",
    actualPace ? `- Average pace (whole session): ${actualPace}` : "",
    row.act_avg_hr != null ? `- Average HR: ${row.act_avg_hr} bpm` : "",
    maxHr != null && actualIntervals.length === 0
      ? `- Max HR: ${maxHr} bpm`
      : "",
    row.act_load != null ? `- Training load: ${row.act_load}` : "",
    row.act_rpe != null ? `- Perceived effort (RPE): ${row.act_rpe}/10` : "",
    row.act_notes ? `- Athlete's note: ${row.act_notes}` : "",
    row.act_source === "manual"
      ? "- (Logged manually — no device data, so treat these as approximate.)"
      : "",
    ...(actualIntervals.length ? actualIntervals : []),
  );

  if (row.w_feedback) {
    lines.push(
      "",
      `Feedback already given to the athlete on this run: ${row.w_feedback}`,
    );
  }

  return lines.filter((l) => l !== "").join("\n");
}
