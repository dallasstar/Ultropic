import { createHash, randomUUID } from "node:crypto";

import { pool, type Queryable } from "@/lib/db";

export type WorkoutSegment = {
  label: string;
  detail: string;
  durationMin: number;
  // Precise duration in seconds — the source of truth for short steps (strides,
  // reps, recoveries) that whole minutes can't express. When set + positive it
  // wins over durationMin; older rows omit it and fall back to durationMin.
  durationSec?: number | null;
  // Per-step pace target (seconds per km) for structured watch workouts.
  // Optional: older rows + non-running steps may omit these.
  targetPaceMinSPerKm?: number | null;
  targetPaceMaxSPerKm?: number | null;
  // PRIMARY intensity axis (Phase 1). effort = a plain descriptor the runner
  // executes by feel ("easy / conversation", "steady", "comfortably hard",
  // "hard"); rpe = a 0–10 band ("2-3", "8-9"). Pace is the secondary watch
  // reference. Optional: older rows + pure rest/mobility steps omit these.
  effort?: string | null;
  rpe?: string | null;
};

export type WorkoutStatus = "planned" | "completed" | "missed" | "skipped";

export type GeneratedWorkout = {
  date: string;
  description: string;
  workoutType: string;
  plannedDistanceKm: number | null;
  plannedDurationMin: number | null;
  targetPaceMinSPerKm: number | null;
  targetPaceMaxSPerKm: number | null;
  targetHrZone: number | null;
  targetElevationGainM: number | null;
  structure: WorkoutSegment[];
  coachRationale: string | null;
};

export type TrainingPlanStatus =
  | "queued"
  | "generating"
  | "generated"
  | "pushed"
  | "generation_failed"
  | "push_failed";

export type StoredTrainingPlan = {
  id: string;
  userId: string;
  openaiResponseId: string | null;
  vectorStoreId: string | null;
  structuredStartDate: string | null;
  methodologyKey: string | null;
  bookScheduleKey: string | null;
  volumeRuleVersion: string | null;
  availabilityRuleVersion: string | null;
  availabilityStatus: "feasible" | "constrained" | "infeasible" | null;
  availabilityAudit: Record<string, unknown> | null;
  volumeSanityAudit: Record<string, unknown> | null;
  phaseStrategyVersion: string | null;
  phaseStrategySummary: string | null;
  phaseStrategyAudit: Record<string, unknown> | null;
  status: TrainingPlanStatus;
  pushError: string | null;
  generationError: string | null;
  requestedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type StoredTrainingPlanWorkout = {
  id: string;
  planId: string;
  userId: string;
  date: string;
  description: string;
  workoutType: string | null;
  plannedDistanceKm: number | null;
  plannedDurationMin: number | null;
  targetPaceMinSPerKm: number | null;
  targetPaceMaxSPerKm: number | null;
  targetHrZone: number | null;
  targetElevationGainM: number | null;
  structure: WorkoutSegment[];
  coachRationale: string | null;
  status: WorkoutStatus;
  completedActivityId: string | null;
  coachFeedback: string | null;
  weekNumber: number | null;
  published: boolean;
  coachModified: boolean;
  intervalsExternalId: string;
  intervalsEventId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type StoredTrainingPlanWithWorkouts = {
  plan: StoredTrainingPlan;
  workouts: StoredTrainingPlanWorkout[];
};

type TrainingPlanRow = {
  id: string;
  user_id: string;
  openai_response_id: string | null;
  vector_store_id: string | null;
  structured_start_date: string | Date | null;
  methodology_key: string | null;
  book_schedule_key: string | null;
  volume_rule_version: string | null;
  availability_rule_version: string | null;
  availability_status: "feasible" | "constrained" | "infeasible" | null;
  availability_audit: Record<string, unknown> | null;
  volume_sanity_audit: Record<string, unknown> | null;
  phase_strategy_version: string | null;
  phase_strategy_summary: string | null;
  phase_strategy_audit: Record<string, unknown> | null;
  status: TrainingPlanStatus;
  push_error: string | null;
  generation_error: string | null;
  requested_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

const PLAN_COLUMNS = `id, user_id, openai_response_id, vector_store_id, structured_start_date, methodology_key, book_schedule_key, volume_rule_version, availability_rule_version, availability_status, availability_audit, volume_sanity_audit, phase_strategy_version, phase_strategy_summary, phase_strategy_audit, status, push_error, generation_error, requested_at, created_at, updated_at`;

type TrainingPlanWorkoutRow = {
  id: string;
  plan_id: string;
  user_id: string;
  workout_date: string | Date;
  description: string;
  workout_type: string | null;
  planned_distance_km: string | number | null;
  planned_duration_min: number | null;
  target_pace_min_s_per_km: number | null;
  target_pace_max_s_per_km: number | null;
  target_hr_zone: number | null;
  target_elevation_gain_m: number | null;
  structure: WorkoutSegment[] | null;
  coach_rationale: string | null;
  status: WorkoutStatus;
  completed_activity_id: string | null;
  coach_feedback: string | null;
  week_number: number | null;
  published: boolean;
  coach_modified: boolean;
  intervals_external_id: string;
  intervals_event_id: string | null;
  created_at: Date;
  updated_at: Date;
};

const WORKOUT_COLUMNS = `id, plan_id, user_id, workout_date, description,
  workout_type, planned_distance_km, planned_duration_min,
  target_pace_min_s_per_km, target_pace_max_s_per_km, target_hr_zone,
  target_elevation_gain_m,
  structure, coach_rationale, status, completed_activity_id, coach_feedback,
  week_number, published, coach_modified,
  intervals_external_id, intervals_event_id, created_at, updated_at`;

function mapPlan(row: TrainingPlanRow): StoredTrainingPlan {
  return {
    id: row.id,
    userId: row.user_id,
    openaiResponseId: row.openai_response_id,
    vectorStoreId: row.vector_store_id,
    structuredStartDate:
      row.structured_start_date instanceof Date
        ? row.structured_start_date.toISOString().slice(0, 10)
        : row.structured_start_date,
    methodologyKey: row.methodology_key,
    bookScheduleKey: row.book_schedule_key,
    volumeRuleVersion: row.volume_rule_version,
    availabilityRuleVersion: row.availability_rule_version,
    availabilityStatus: row.availability_status,
    availabilityAudit: row.availability_audit,
    volumeSanityAudit: row.volume_sanity_audit,
    phaseStrategyVersion: row.phase_strategy_version,
    phaseStrategySummary: row.phase_strategy_summary,
    phaseStrategyAudit: row.phase_strategy_audit,
    status: row.status,
    pushError: row.push_error,
    generationError: row.generation_error,
    requestedAt: row.requested_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapWorkout(row: TrainingPlanWorkoutRow): StoredTrainingPlanWorkout {
  const date =
    row.workout_date instanceof Date
      ? row.workout_date.toISOString().slice(0, 10)
      : row.workout_date;

  return {
    id: row.id,
    planId: row.plan_id,
    userId: row.user_id,
    date,
    description: row.description,
    workoutType: row.workout_type,
    plannedDistanceKm:
      row.planned_distance_km === null ? null : Number(row.planned_distance_km),
    plannedDurationMin: row.planned_duration_min,
    targetPaceMinSPerKm: row.target_pace_min_s_per_km,
    targetPaceMaxSPerKm: row.target_pace_max_s_per_km,
    targetHrZone: row.target_hr_zone,
    targetElevationGainM: row.target_elevation_gain_m,
    structure: Array.isArray(row.structure) ? row.structure : [],
    coachRationale: row.coach_rationale,
    status: row.status,
    completedActivityId: row.completed_activity_id,
    coachFeedback: row.coach_feedback,
    weekNumber: row.week_number,
    published: row.published,
    coachModified: row.coach_modified,
    intervalsExternalId: row.intervals_external_id,
    intervalsEventId: row.intervals_event_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function buildExternalId(userId: string, date: string) {
  const userHash = createHash("sha256").update(userId).digest("hex").slice(0, 24);
  return `ultropic:${userHash}:${date}`;
}

export async function createTrainingPlan(values: {
  userId: string;
  openaiResponseId: string | null;
  vectorStoreId: string | null;
  workouts: GeneratedWorkout[];
}) {
  const planId = randomUUID();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const planResult = await client.query<TrainingPlanRow>(
      `INSERT INTO training_plans (id, user_id, openai_response_id, vector_store_id)
       VALUES ($1, $2, $3, $4)
       RETURNING ${PLAN_COLUMNS}`,
      [planId, values.userId, values.openaiResponseId, values.vectorStoreId],
    );

    const workouts: StoredTrainingPlanWorkout[] = [];
    for (const workout of values.workouts) {
      const workoutResult = await client.query<TrainingPlanWorkoutRow>(
        `INSERT INTO training_plan_workouts (
           id, plan_id, user_id, workout_date, description,
           workout_type, planned_distance_km, planned_duration_min,
           target_pace_min_s_per_km, target_pace_max_s_per_km, target_hr_zone,
           structure, coach_rationale, intervals_external_id,
           target_elevation_gain_m
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15
         )
         RETURNING ${WORKOUT_COLUMNS}`,
        [
          randomUUID(),
          planId,
          values.userId,
          workout.date,
          workout.description,
          workout.workoutType,
          workout.plannedDistanceKm,
          workout.plannedDurationMin,
          workout.targetPaceMinSPerKm,
          workout.targetPaceMaxSPerKm,
          workout.targetHrZone,
          JSON.stringify(workout.structure ?? []),
          workout.coachRationale,
          buildExternalId(values.userId, workout.date),
          workout.targetElevationGainM,
        ],
      );
      workouts.push(mapWorkout(workoutResult.rows[0]));
    }

    await client.query("COMMIT");

    return {
      plan: mapPlan(planResult.rows[0]),
      workouts,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getLatestTrainingPlanByUserId(
  userId: string,
): Promise<StoredTrainingPlanWithWorkouts | null> {
  const planResult = await pool.query<TrainingPlanRow>(
    `SELECT ${PLAN_COLUMNS}
     FROM training_plans
     WHERE user_id = $1
     ORDER BY updated_at DESC
     LIMIT 1`,
    [userId],
  );

  if (planResult.rowCount === 0) {
    return null;
  }

  const plan = mapPlan(planResult.rows[0]);
  const workoutResult = await pool.query<TrainingPlanWorkoutRow>(
    `SELECT ${WORKOUT_COLUMNS}
     FROM training_plan_workouts
     WHERE plan_id = $1
     ORDER BY workout_date ASC`,
    [plan.id],
  );

  return {
    plan,
    workouts: workoutResult.rows.map(mapWorkout),
  };
}

export async function getFutureTrainingPlanWorkoutsByUserId(userId: string) {
  const result = await pool.query<TrainingPlanWorkoutRow>(
    `SELECT ${WORKOUT_COLUMNS}
     FROM training_plan_workouts
     WHERE user_id = $1 AND workout_date >= CURRENT_DATE
     ORDER BY workout_date ASC`,
    [userId],
  );

  return result.rows.map(mapWorkout);
}

export async function replaceTrainingPlan(values: {
  planId: string;
  userId: string;
  openaiResponseId: string | null;
  vectorStoreId: string | null;
  workouts: GeneratedWorkout[];
}) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const planResult = await client.query<TrainingPlanRow>(
      `UPDATE training_plans
       SET
         openai_response_id = $3,
         vector_store_id = $4,
         status = 'generated',
         push_error = NULL,
         generation_error = NULL,
         updated_at = NOW()
       WHERE id = $1 AND user_id = $2
       RETURNING ${PLAN_COLUMNS}`,
      [values.planId, values.userId, values.openaiResponseId, values.vectorStoreId],
    );

    if (planResult.rowCount === 0) {
      throw new Error("Training plan was not found.");
    }

    await client.query(`DELETE FROM training_plan_workouts WHERE plan_id = $1`, [
      values.planId,
    ]);

    const workouts: StoredTrainingPlanWorkout[] = [];
    for (const workout of values.workouts) {
      const workoutResult = await client.query<TrainingPlanWorkoutRow>(
        `INSERT INTO training_plan_workouts (
           id, plan_id, user_id, workout_date, description,
           workout_type, planned_distance_km, planned_duration_min,
           target_pace_min_s_per_km, target_pace_max_s_per_km, target_hr_zone,
           structure, coach_rationale, intervals_external_id,
           target_elevation_gain_m
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15
         )
         RETURNING ${WORKOUT_COLUMNS}`,
        [
          randomUUID(),
          values.planId,
          values.userId,
          workout.date,
          workout.description,
          workout.workoutType,
          workout.plannedDistanceKm,
          workout.plannedDurationMin,
          workout.targetPaceMinSPerKm,
          workout.targetPaceMaxSPerKm,
          workout.targetHrZone,
          JSON.stringify(workout.structure ?? []),
          workout.coachRationale,
          buildExternalId(values.userId, workout.date),
          workout.targetElevationGainM,
        ],
      );
      workouts.push(mapWorkout(workoutResult.rows[0]));
    }

    await client.query("COMMIT");

    return {
      plan: mapPlan(planResult.rows[0]),
      workouts,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function markTrainingPlanPushed(
  planId: string,
  eventIdsByExternalId: Map<string, string>,
) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    for (const [externalId, eventId] of eventIdsByExternalId) {
      await client.query(
        `UPDATE training_plan_workouts
         SET intervals_event_id = $1, updated_at = NOW()
         WHERE plan_id = $2 AND intervals_external_id = $3`,
        [eventId, planId, externalId],
      );
    }

    await client.query(
      `UPDATE training_plans
       SET status = 'pushed', push_error = NULL, updated_at = NOW()
       WHERE id = $1`,
      [planId],
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function markTrainingPlanPushFailed(planId: string, error: string) {
  await pool.query(
    `UPDATE training_plans
     SET status = 'push_failed', push_error = $2, updated_at = NOW()
     WHERE id = $1`,
    [planId, error.slice(0, 4000)],
  );
}

const IN_FLIGHT_STATUSES = ["queued", "generating"] as const;

// A job in-flight longer than this is presumed dead (e.g. the process
// restarted mid-generation) and may be re-queued. Matches the UI's stall
// threshold so the "Regenerate" button always works once it appears.
const STALL_RECOVERY_MS = 5 * 60 * 1000;

export type EnqueuePlanResult = {
  planId: string;
  alreadyInFlight: boolean;
};

/**
 * Move a user's plan into the `queued` state so a background job can pick it
 * up. Guarded with a row lock so concurrent requests can't queue two jobs:
 * if a fresh job is already queued or generating, the existing plan id is
 * returned with `alreadyInFlight: true` and nothing is changed. A job whose
 * `requested_at` is older than the stall threshold is treated as dead and
 * re-queued so it can recover.
 */
export async function enqueuePlan(
  userId: string,
  opts: { structuredStartDate?: string } = {},
): Promise<EnqueuePlanResult> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const existing = await client.query<{
      id: string;
      status: TrainingPlanStatus;
      requested_at: Date | null;
    }>(
      `SELECT id, status, requested_at
       FROM training_plans
       WHERE user_id = $1
       ORDER BY updated_at DESC
       LIMIT 1
       FOR UPDATE`,
      [userId],
    );

    if (existing.rowCount && existing.rows[0]) {
      const { id, status, requested_at } = existing.rows[0];
      const isInFlight = IN_FLIGHT_STATUSES.includes(
        status as (typeof IN_FLIGHT_STATUSES)[number],
      );
      const isStalled =
        !requested_at ||
        Date.now() - requested_at.getTime() > STALL_RECOVERY_MS;
      if (isInFlight && !isStalled) {
        if (opts.structuredStartDate) {
          await client.query(
            `UPDATE training_plans
             SET structured_start_date = $2, updated_at = NOW()
             WHERE id = $1`,
            [id, opts.structuredStartDate],
          );
        }
        await client.query("COMMIT");
        return { planId: id, alreadyInFlight: true };
      }

      await client.query(
        `UPDATE training_plans
         SET status = 'queued',
             requested_at = NOW(),
             structured_start_date = COALESCE($2::date, structured_start_date),
             push_error = NULL,
             generation_error = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [id, opts.structuredStartDate ?? null],
      );
      await client.query("COMMIT");
      return { planId: id, alreadyInFlight: false };
    }

    const planId = randomUUID();
    await client.query(
      `INSERT INTO training_plans (id, user_id, status, requested_at, structured_start_date)
       VALUES ($1, $2, 'queued', NOW(), $3)`,
      [planId, userId, opts.structuredStartDate ?? null],
    );
    await client.query("COMMIT");
    return { planId, alreadyInFlight: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getTrainingPlanById(
  planId: string,
  userId: string,
): Promise<StoredTrainingPlan | null> {
  const result = await pool.query<TrainingPlanRow>(
    `SELECT ${PLAN_COLUMNS}
     FROM training_plans
     WHERE id = $1 AND user_id = $2
     LIMIT 1`,
    [planId, userId],
  );
  return result.rowCount ? mapPlan(result.rows[0]) : null;
}

export async function markTrainingPlanGenerating(planId: string) {
  await pool.query(
    `UPDATE training_plans
     SET status = 'generating',
         push_error = NULL,
         generation_error = NULL,
         updated_at = NOW()
     WHERE id = $1`,
    [planId],
  );
}

export async function setTrainingPlanAvailabilityAudit(
  planId: string,
  userId: string,
  audit: {
    ruleVersion: string;
    status: "feasible" | "constrained" | "infeasible";
    details: Record<string, unknown>;
  },
) {
  await pool.query(
    `UPDATE training_plans
     SET availability_rule_version = $3,
         availability_status = $4,
         availability_audit = $5::jsonb,
         updated_at = NOW()
     WHERE id = $1 AND user_id = $2`,
    [
      planId,
      userId,
      audit.ruleVersion,
      audit.status,
      JSON.stringify(audit.details),
    ],
  );
}

export async function markTrainingPlanGenerationFailed(
  planId: string,
  error: string,
) {
  await pool.query(
    `UPDATE training_plans
     SET status = 'generation_failed',
         generation_error = $2,
         updated_at = NOW()
     WHERE id = $1`,
    [planId, error.slice(0, 4000)],
  );
}

export async function getWorkoutsInRange(
  userId: string,
  start: string,
  end: string,
  db: Queryable = pool,
): Promise<StoredTrainingPlanWorkout[]> {
  const result = await db.query<TrainingPlanWorkoutRow>(
    `SELECT ${WORKOUT_COLUMNS}
     FROM training_plan_workouts
     WHERE user_id = $1 AND workout_date BETWEEN $2 AND $3
     ORDER BY workout_date ASC`,
    [userId, start, end],
  );
  return result.rows.map(mapWorkout);
}

/**
 * Replace the detailed workouts within a date window, preserving any already
 * `completed` days (and their feedback/activity links). Past dates outside the
 * window are untouched.
 */
export async function replaceWindowWorkouts(values: {
  planId: string;
  userId: string;
  windowStart: string;
  windowEnd: string;
  workouts: GeneratedWorkout[];
  weekByDate: Record<string, number | null>;
}) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Carry forward the Intervals event id + published flag of any row we're
    // about to delete, keyed by date (external_id is date-derived, so the new
    // row for that date reuses it). Without this, re-detailing a published RUN
    // day into a non-run (local-only) would orphan its event on the watch: the
    // push skips non-runs, and publishWindow's stale-cleanup can only delete an
    // event whose row still carries the id. Carrying it onto the replacement row
    // lets that cleanup find and remove the orphan.
    const priorPublished = await client.query<{
      workout_date: string | Date;
      intervals_event_id: string | null;
      published: boolean;
    }>(
      `SELECT workout_date, intervals_event_id, published
       FROM training_plan_workouts
       WHERE plan_id = $1 AND user_id = $2
         AND workout_date BETWEEN $3 AND $4
         AND status <> 'completed'
         AND coach_modified = FALSE
         AND intervals_event_id IS NOT NULL`,
      [values.planId, values.userId, values.windowStart, values.windowEnd],
    );
    const priorByDate = new Map<string, { eventId: string | null; published: boolean }>();
    for (const r of priorPublished.rows) {
      const d =
        r.workout_date instanceof Date
          ? r.workout_date.toISOString().slice(0, 10)
          : r.workout_date;
      priorByDate.set(d, { eventId: r.intervals_event_id, published: r.published });
    }

    // Preserve completed days AND coach-adjusted days so regeneration /
    // roll-forward never silently overwrites an explicit coach decision.
    await client.query(
      `DELETE FROM training_plan_workouts
       WHERE plan_id = $1 AND user_id = $2
         AND workout_date BETWEEN $3 AND $4
         AND status <> 'completed'
         AND coach_modified = FALSE`,
      [values.planId, values.userId, values.windowStart, values.windowEnd],
    );

    const survived = await client.query<{ workout_date: string | Date }>(
      `SELECT workout_date FROM training_plan_workouts
       WHERE plan_id = $1 AND user_id = $2 AND workout_date BETWEEN $3 AND $4`,
      [values.planId, values.userId, values.windowStart, values.windowEnd],
    );
    const survivedDates = new Set(
      survived.rows.map((r) =>
        r.workout_date instanceof Date
          ? r.workout_date.toISOString().slice(0, 10)
          : r.workout_date,
      ),
    );

    for (const w of values.workouts) {
      if (survivedDates.has(w.date)) {
        continue;
      }
      const prior = priorByDate.get(w.date);
      await client.query(
        `INSERT INTO training_plan_workouts (
           id, plan_id, user_id, workout_date, description,
           workout_type, planned_distance_km, planned_duration_min,
           target_pace_min_s_per_km, target_pace_max_s_per_km, target_hr_zone,
           structure, coach_rationale, week_number, intervals_external_id,
           target_elevation_gain_m, intervals_event_id, published
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15, $16, $17, $18
         )`,
        [
          randomUUID(),
          values.planId,
          values.userId,
          w.date,
          w.description,
          w.workoutType,
          w.plannedDistanceKm,
          w.plannedDurationMin,
          w.targetPaceMinSPerKm,
          w.targetPaceMaxSPerKm,
          w.targetHrZone,
          JSON.stringify(w.structure ?? []),
          w.coachRationale,
          values.weekByDate[w.date] ?? null,
          buildExternalId(values.userId, w.date),
          w.targetElevationGainM,
          prior?.eventId ?? null,
          prior?.published ?? false,
        ],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function markWindowPublished(
  planId: string,
  windowStart: string,
  windowEnd: string,
  eventIdsByExternalId: Map<string, string>,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE training_plan_workouts
       SET published = TRUE, updated_at = NOW()
       WHERE plan_id = $1 AND workout_date BETWEEN $2 AND $3`,
      [planId, windowStart, windowEnd],
    );
    for (const [externalId, eventId] of eventIdsByExternalId) {
      await client.query(
        `UPDATE training_plan_workouts
         SET intervals_event_id = $1, updated_at = NOW()
         WHERE plan_id = $2 AND intervals_external_id = $3`,
        [eventId, planId, externalId],
      );
    }
    await client.query(
      `UPDATE training_plans
       SET status = 'pushed', push_error = NULL, published_through = $2,
           updated_at = NOW()
       WHERE id = $1`,
      [planId, windowEnd],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getPublishedBeyond(
  userId: string,
  windowEnd: string,
): Promise<StoredTrainingPlanWorkout[]> {
  const result = await pool.query<TrainingPlanWorkoutRow>(
    `SELECT ${WORKOUT_COLUMNS}
     FROM training_plan_workouts
     WHERE user_id = $1 AND published = TRUE AND workout_date > $2
     ORDER BY workout_date ASC`,
    [userId, windowEnd],
  );
  return result.rows.map(mapWorkout);
}

export async function getWorkoutByDate(
  userId: string,
  date: string,
  db: Queryable = pool,
): Promise<StoredTrainingPlanWorkout | null> {
  const result = await db.query<TrainingPlanWorkoutRow>(
    `SELECT ${WORKOUT_COLUMNS}
     FROM training_plan_workouts
     WHERE user_id = $1 AND workout_date = $2
     ORDER BY updated_at DESC LIMIT 1`,
    [userId, date],
  );
  return result.rowCount ? mapWorkout(result.rows[0]) : null;
}

export async function getWorkoutById(
  userId: string,
  id: string,
): Promise<StoredTrainingPlanWorkout | null> {
  const result = await pool.query<TrainingPlanWorkoutRow>(
    `SELECT ${WORKOUT_COLUMNS}
     FROM training_plan_workouts
     WHERE id = $1 AND user_id = $2
     LIMIT 1`,
    [id, userId],
  );
  return result.rowCount ? mapWorkout(result.rows[0]) : null;
}

/**
 * Update a workout's coaching fields. A null argument leaves that field
 * unchanged (COALESCE), so the coach can change just what it intends to.
 */
export async function updateWorkoutFields(
  id: string,
  fields: {
    workoutType: string | null;
    description: string | null;
    plannedDistanceKm: number | null;
    plannedDurationMin: number | null;
  },
  db: Queryable = pool,
) {
  await db.query(
    `UPDATE training_plan_workouts
     SET workout_type = COALESCE($2, workout_type),
         description = COALESCE($3, description),
         planned_distance_km = COALESCE($4, planned_distance_km),
         planned_duration_min = COALESCE($5, planned_duration_min),
         coach_modified = TRUE,
         updated_at = NOW()
     WHERE id = $1`,
    [
      id,
      fields.workoutType,
      fields.description,
      fields.plannedDistanceKm,
      fields.plannedDurationMin,
    ],
  );
}

export type WorkoutPrescriptionFields = {
  workoutType: string | null;
  description: string;
  plannedDistanceKm: number | null;
  plannedDurationMin: number | null;
  targetPaceMinSPerKm: number | null;
  targetPaceMaxSPerKm: number | null;
  targetHrZone: number | null;
  targetElevationGainM: number | null;
  structure: WorkoutSegment[];
  coachRationale: string | null;
};

/**
 * Overwrite a workout's ENTIRE prescription EXACTLY (unlike updateWorkoutFields,
 * which COALESCEs a null to "leave unchanged"). Carries the structured segment
 * breakdown + paces too, so a session can be MOVED wholesale (delay) or restored
 * faithfully from a before-snapshot (Undo) without leaving a stale breakdown.
 * Marks coach_modified so a roll-forward re-detail won't clobber the edit.
 */
export async function overwriteWorkoutPrescription(
  id: string,
  p: WorkoutPrescriptionFields,
  db: Queryable = pool,
) {
  await db.query(
    `UPDATE training_plan_workouts
     SET workout_type = $2,
         description = $3,
         planned_distance_km = $4,
         planned_duration_min = $5,
         target_pace_min_s_per_km = $6,
         target_pace_max_s_per_km = $7,
         target_hr_zone = $8,
         target_elevation_gain_m = $9,
         structure = $10::jsonb,
         coach_rationale = $11,
         coach_modified = TRUE,
         updated_at = NOW()
     WHERE id = $1`,
    [
      id,
      p.workoutType,
      p.description,
      p.plannedDistanceKm,
      p.plannedDurationMin,
      p.targetPaceMinSPerKm,
      p.targetPaceMaxSPerKm,
      p.targetHrZone,
      p.targetElevationGainM,
      JSON.stringify(p.structure ?? []),
      p.coachRationale,
    ],
  );
}

export async function unpublishWorkouts(ids: string[]) {
  if (ids.length === 0) {
    return;
  }
  await pool.query(
    `UPDATE training_plan_workouts
     SET published = FALSE, intervals_event_id = NULL, updated_at = NOW()
     WHERE id = ANY($1)`,
    [ids],
  );
}
