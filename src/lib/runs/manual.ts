import { randomUUID } from "crypto";

import { pool } from "@/lib/db";
import { withUserLock } from "@/lib/locks";

// Manual run logging. A hand-entered run is stored as a normal
// intervals_activities row with source='manual', so it flows through every
// existing surface for free — run detail, the lap-less actual panel, weekly
// volume, Progress, and the coach. All metrics are optional; a blank log just
// marks the day done (no activity row). A real synced run always wins: we never
// overwrite a source='intervals' activity, and match-activities supersedes a
// manual placeholder once the device data lands.

export type ManualRunInput = {
  distanceKm?: number | null;
  durationMin?: number | null;
  elevationGainM?: number | null;
  avgHr?: number | null;
  rpe?: number | null;
  notes?: string | null;
};

type CleanMetrics = {
  distanceM: number | null;
  movingTimeS: number | null;
  paceSPerKm: number | null;
  elevationGainM: number | null;
  avgHr: number | null;
  rpe: number | null;
  notes: string | null;
};

function posNum(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number((value as string) ?? NaN);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function clean(input: ManualRunInput): CleanMetrics {
  const distanceKm = posNum(input.distanceKm);
  const durationMin = posNum(input.durationMin);
  const distanceM = distanceKm === null ? null : Math.round(distanceKm * 1000);
  const movingTimeS = durationMin === null ? null : Math.round(durationMin * 60);
  const paceSPerKm =
    distanceM && distanceM > 0 && movingTimeS
      ? movingTimeS / (distanceM / 1000)
      : null;
  const elevRaw = posNum(input.elevationGainM);
  const hrRaw = posNum(input.avgHr);
  const rpeRaw = posNum(input.rpe);
  const notes =
    typeof input.notes === "string" && input.notes.trim()
      ? input.notes.trim().slice(0, 500)
      : null;
  return {
    distanceM,
    movingTimeS,
    paceSPerKm,
    elevationGainM: elevRaw === null ? null : Math.round(elevRaw),
    avgHr: hrRaw === null ? null : Math.round(hrRaw),
    rpe: rpeRaw === null ? null : Math.min(10, Math.max(1, Math.round(rpeRaw))),
    notes,
  };
}

function hasAnyMetric(m: CleanMetrics): boolean {
  return (
    m.distanceM !== null ||
    m.movingTimeS !== null ||
    m.elevationGainM !== null ||
    m.avgHr !== null ||
    m.rpe !== null ||
    m.notes !== null
  );
}

type WorkoutRow = {
  workout_date: string | Date;
  completed_activity_id: string | null;
  act_source: string | null;
};

function ymd(value: string | Date): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value;
}

/**
 * Log (or edit) a manual run for a plan workout and mark it completed. Returns
 * the linked activity id, or "completed" when no metrics were given (adherence
 * only, no activity row), or null if the workout isn't the user's. Never
 * overwrites a real synced run — if the day already linked one, that wins.
 *
 * Serialized per user (advisory lock): the SELECT-then-INSERT was racy — two
 * concurrent saves could each create a manual activity with only one linked,
 * leaving an orphan that showed up as a phantom self-directed run.
 */
export async function logManualRun(
  userId: string,
  workoutId: string,
  input: ManualRunInput,
): Promise<string | "completed" | null> {
  return withUserLock(userId, { blocking: true }, () =>
    logManualRunLocked(userId, workoutId, input),
  );
}

async function logManualRunLocked(
  userId: string,
  workoutId: string,
  input: ManualRunInput,
): Promise<string | "completed" | null> {
  const found = await pool.query<WorkoutRow>(
    `SELECT w.workout_date, w.completed_activity_id, a.source AS act_source
     FROM training_plan_workouts w
     LEFT JOIN intervals_activities a ON a.id = w.completed_activity_id
     WHERE w.id = $1 AND w.user_id = $2
     LIMIT 1`,
    [workoutId, userId],
  );
  if (found.rowCount === 0) {
    return null;
  }
  const row = found.rows[0];
  const date = ymd(row.workout_date);
  const m = clean(input);

  // A real device run is authoritative for metrics — but the athlete's
  // subjective fields (RPE, note) are theirs; store them on the synced run
  // rather than silently discarding the submission.
  if (row.act_source === "intervals") {
    if (m.rpe !== null || m.notes !== null) {
      await pool.query(
        `UPDATE intervals_activities
         SET rpe = COALESCE($3, rpe), notes = COALESCE($4, notes),
             updated_at = NOW()
         WHERE id = $1 AND user_id = $2`,
        [row.completed_activity_id, userId, m.rpe, m.notes],
      );
    }
    await pool.query(
      `UPDATE training_plan_workouts
       SET status = 'completed', updated_at = NOW()
       WHERE id = $1 AND user_id = $2`,
      [workoutId, userId],
    );
    return row.completed_activity_id;
  }

  // No metrics: adherence-only complete. Drop any prior manual row so editing
  // back down to "no details" doesn't leave a stale activity behind.
  if (!hasAnyMetric(m)) {
    if (row.act_source === "manual" && row.completed_activity_id) {
      await pool.query(
        `DELETE FROM intervals_activities WHERE id = $1 AND user_id = $2`,
        [row.completed_activity_id, userId],
      );
    }
    await pool.query(
      `UPDATE training_plan_workouts
       SET status = 'completed', completed_activity_id = NULL, updated_at = NOW()
       WHERE id = $1 AND user_id = $2`,
      [workoutId, userId],
    );
    return "completed";
  }

  // Edit in place when a manual row already backs this workout; else create one.
  const existingManualId =
    row.act_source === "manual" ? row.completed_activity_id : null;
  const activityId = existingManualId ?? `manual:${randomUUID()}`;

  if (existingManualId) {
    await pool.query(
      `UPDATE intervals_activities
       SET start_date = $3, distance_m = $4, moving_time_s = $5,
           elapsed_time_s = $5, average_pace_s_per_km = $6,
           total_elevation_gain_m = $7, average_heartrate = $8,
           rpe = $9, notes = $10, updated_at = NOW()
       WHERE id = $1 AND user_id = $2`,
      [
        existingManualId,
        userId,
        date,
        m.distanceM,
        m.movingTimeS,
        m.paceSPerKm,
        m.elevationGainM,
        m.avgHr,
        m.rpe,
        m.notes,
      ],
    );
  } else {
    await pool.query(
      `INSERT INTO intervals_activities (
         id, user_id, athlete_id, start_date, type, name,
         distance_m, moving_time_s, elapsed_time_s, total_elevation_gain_m,
         average_heartrate, average_pace_s_per_km, rpe, notes, source, raw, updated_at
       ) VALUES (
         $1, $2, NULL, $3, 'Run', NULL,
         $4, $5, $5, $6, $7, $8, $9, $10, 'manual', $11::jsonb, NOW()
       )`,
      [
        activityId,
        userId,
        date,
        m.distanceM,
        m.movingTimeS,
        m.elevationGainM,
        m.avgHr,
        m.paceSPerKm,
        m.rpe,
        m.notes,
        JSON.stringify({ source: "manual" }),
      ],
    );
  }

  await pool.query(
    `UPDATE training_plan_workouts
     SET status = 'completed', completed_activity_id = $3, updated_at = NOW()
     WHERE id = $1 AND user_id = $2`,
    [workoutId, userId, activityId],
  );
  return activityId;
}

/**
 * Undo completion (toStatus 'planned') or skip (toStatus 'skipped') a workout.
 * If a manual row backed it, delete that row so it can't reappear. A real
 * synced run is never deleted: on undo it stays linked (the matcher will
 * re-evaluate the day), on skip the link is cleared — the athlete explicitly
 * declined the prescription, so the day must stop showing/counting completed
 * stats; the run remains visible as a self-directed activity. Returns false if
 * the workout isn't the user's. Serialized per user like logManualRun.
 */
export async function clearWorkoutCompletion(
  userId: string,
  workoutId: string,
  toStatus: "planned" | "skipped" = "planned",
): Promise<boolean> {
  const result = await withUserLock(userId, { blocking: true }, () =>
    clearWorkoutCompletionLocked(userId, workoutId, toStatus),
  );
  return result ?? false;
}

async function clearWorkoutCompletionLocked(
  userId: string,
  workoutId: string,
  toStatus: "planned" | "skipped",
): Promise<boolean> {
  const found = await pool.query<WorkoutRow>(
    `SELECT w.workout_date, w.completed_activity_id, a.source AS act_source
     FROM training_plan_workouts w
     LEFT JOIN intervals_activities a ON a.id = w.completed_activity_id
     WHERE w.id = $1 AND w.user_id = $2
     LIMIT 1`,
    [workoutId, userId],
  );
  if (found.rowCount === 0) {
    return false;
  }
  const row = found.rows[0];
  if (row.act_source === "manual" && row.completed_activity_id) {
    await pool.query(
      `DELETE FROM intervals_activities WHERE id = $1 AND user_id = $2`,
      [row.completed_activity_id, userId],
    );
    await pool.query(
      `UPDATE training_plan_workouts
       SET status = $3, completed_activity_id = NULL, updated_at = NOW()
       WHERE id = $1 AND user_id = $2`,
      [workoutId, userId, toStatus],
    );
    return true;
  }
  const clearLink = toStatus === "skipped";
  await pool.query(
    `UPDATE training_plan_workouts
     SET status = $3,
         completed_activity_id = CASE WHEN $4 THEN NULL ELSE completed_activity_id END,
         updated_at = NOW()
     WHERE id = $1 AND user_id = $2`,
    [workoutId, userId, toStatus, clearLink],
  );
  return true;
}
