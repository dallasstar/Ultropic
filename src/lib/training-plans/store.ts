import { createHash, randomUUID } from "node:crypto";

import { pool } from "@/lib/db";

export type GeneratedWorkout = {
  date: string;
  description: string;
};

export type StoredTrainingPlan = {
  id: string;
  userId: string;
  openaiResponseId: string | null;
  vectorStoreId: string | null;
  status: "generated" | "pushed" | "push_failed";
  pushError: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type StoredTrainingPlanWorkout = {
  id: string;
  planId: string;
  userId: string;
  date: string;
  description: string;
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
  status: "generated" | "pushed" | "push_failed";
  push_error: string | null;
  created_at: Date;
  updated_at: Date;
};

type TrainingPlanWorkoutRow = {
  id: string;
  plan_id: string;
  user_id: string;
  workout_date: string | Date;
  description: string;
  intervals_external_id: string;
  intervals_event_id: string | null;
  created_at: Date;
  updated_at: Date;
};

function mapPlan(row: TrainingPlanRow): StoredTrainingPlan {
  return {
    id: row.id,
    userId: row.user_id,
    openaiResponseId: row.openai_response_id,
    vectorStoreId: row.vector_store_id,
    status: row.status,
    pushError: row.push_error,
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
       RETURNING id, user_id, openai_response_id, vector_store_id, status, push_error, created_at, updated_at`,
      [planId, values.userId, values.openaiResponseId, values.vectorStoreId],
    );

    const workouts: StoredTrainingPlanWorkout[] = [];
    for (const workout of values.workouts) {
      const workoutResult = await client.query<TrainingPlanWorkoutRow>(
        `INSERT INTO training_plan_workouts (
           id,
           plan_id,
           user_id,
           workout_date,
           description,
           intervals_external_id
         ) VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING
           id,
           plan_id,
           user_id,
           workout_date,
           description,
           intervals_external_id,
           intervals_event_id,
           created_at,
           updated_at`,
        [
          randomUUID(),
          planId,
          values.userId,
          workout.date,
          workout.description,
          buildExternalId(values.userId, workout.date),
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
    `SELECT
       id,
       user_id,
       openai_response_id,
       vector_store_id,
       status,
       push_error,
       created_at,
       updated_at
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
    `SELECT
       id,
       plan_id,
       user_id,
       workout_date,
       description,
       intervals_external_id,
       intervals_event_id,
       created_at,
       updated_at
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
    `SELECT
       id,
       plan_id,
       user_id,
       workout_date,
       description,
       intervals_external_id,
       intervals_event_id,
       created_at,
       updated_at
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
         updated_at = NOW()
       WHERE id = $1 AND user_id = $2
       RETURNING id, user_id, openai_response_id, vector_store_id, status, push_error, created_at, updated_at`,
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
           id,
           plan_id,
           user_id,
           workout_date,
           description,
           intervals_external_id
         ) VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING
           id,
           plan_id,
           user_id,
           workout_date,
           description,
           intervals_external_id,
           intervals_event_id,
           created_at,
           updated_at`,
        [
          randomUUID(),
          values.planId,
          values.userId,
          workout.date,
          workout.description,
          buildExternalId(values.userId, workout.date),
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
