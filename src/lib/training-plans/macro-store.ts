import { randomUUID } from "node:crypto";

import { pool } from "@/lib/db";

export type PlanPhase = "base" | "build" | "peak" | "taper" | "recovery";

export type PlanWeekInput = {
  weekNumber: number;
  startDate: string;
  phase: string;
  targetKm: number | null;
  longRunKm: number | null;
  targetDurationMin?: number | null;
  longRunDurationMin?: number | null;
  targetElevationGainM: number | null;
  focus: string | null;
  coachNote: string | null;
  trainingPhaseKey?: string | null;
  trainingPhaseTitle?: string | null;
  trainingPhaseGoal?: string | null;
  trainingPhaseWeek?: number | null;
  trainingPhaseWeeks?: number | null;
};

export type PlanWeek = PlanWeekInput & { id: string };

type WeekRow = {
  id: string;
  week_number: number;
  start_date: string | Date;
  phase: string | null;
  target_km: string | null;
  long_run_km: string | null;
  target_duration_min: number | null;
  long_run_duration_min: number | null;
  target_elevation_gain_m: string | null;
  focus: string | null;
  coach_note: string | null;
  training_phase_key: string | null;
  training_phase_title: string | null;
  training_phase_goal: string | null;
  training_phase_week: number | null;
  training_phase_weeks: number | null;
};

function toDateStr(v: string | Date) {
  return v instanceof Date ? v.toISOString().slice(0, 10) : v;
}

function mapWeek(row: WeekRow): PlanWeek {
  return {
    id: row.id,
    weekNumber: row.week_number,
    startDate: toDateStr(row.start_date),
    phase: row.phase ?? "",
    targetKm: row.target_km === null ? null : Number(row.target_km),
    longRunKm: row.long_run_km === null ? null : Number(row.long_run_km),
    targetDurationMin: row.target_duration_min,
    longRunDurationMin: row.long_run_duration_min,
    targetElevationGainM:
      row.target_elevation_gain_m === null
        ? null
        : Number(row.target_elevation_gain_m),
    focus: row.focus,
    coachNote: row.coach_note,
    trainingPhaseKey: row.training_phase_key,
    trainingPhaseTitle: row.training_phase_title,
    trainingPhaseGoal: row.training_phase_goal,
    trainingPhaseWeek: row.training_phase_week,
    trainingPhaseWeeks: row.training_phase_weeks,
  };
}

/** Return the user's latest plan id, creating an empty plan row if none. */
export async function getOrCreatePlanId(userId: string): Promise<string> {
  const existing = await pool.query<{ id: string }>(
    `SELECT id FROM training_plans WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 1`,
    [userId],
  );
  if (existing.rowCount && existing.rows[0]) {
    return existing.rows[0].id;
  }
  const id = randomUUID();
  await pool.query(
    `INSERT INTO training_plans (id, user_id) VALUES ($1, $2)`,
    [id, userId],
  );
  return id;
}

export async function setPlanMacro(
  planId: string,
  startDate: string,
  totalWeeks: number,
  methodologyBookKey: string | null = null,
  audit: {
    methodologyKey?: string | null;
    bookScheduleKey?: string | null;
    volumeRuleVersion?: string | null;
    availabilityRuleVersion?: string | null;
    availabilityStatus?: "feasible" | "constrained" | "infeasible" | null;
    availabilityAudit?: Record<string, unknown> | null;
    volumeSanityAudit?: Record<string, unknown> | null;
    phaseStrategyVersion?: string | null;
    phaseStrategySummary?: string | null;
    phaseStrategyAudit?: Record<string, unknown> | null;
  } = {},
) {
  await pool.query(
    `UPDATE training_plans
     SET plan_start_date = $2, total_weeks = $3,
         methodology_book_key = $4,
         methodology_key = $5,
         book_schedule_key = $6,
         volume_rule_version = $7,
         availability_rule_version = $8,
         availability_status = $9,
         availability_audit = $10::jsonb,
         volume_sanity_audit = $11::jsonb,
         phase_strategy_version = $12,
         phase_strategy_summary = $13,
         phase_strategy_audit = $14::jsonb,
         updated_at = NOW()
     WHERE id = $1`,
    [
      planId,
      startDate,
      totalWeeks,
      methodologyBookKey,
      audit.methodologyKey ?? methodologyBookKey,
      audit.bookScheduleKey ?? null,
      audit.volumeRuleVersion ?? null,
      audit.availabilityRuleVersion ?? null,
      audit.availabilityStatus ?? null,
      audit.availabilityAudit ? JSON.stringify(audit.availabilityAudit) : null,
      audit.volumeSanityAudit ? JSON.stringify(audit.volumeSanityAudit) : null,
      audit.phaseStrategyVersion ?? null,
      audit.phaseStrategySummary ?? null,
      audit.phaseStrategyAudit ? JSON.stringify(audit.phaseStrategyAudit) : null,
    ],
  );
}

/** Replace all macro weeks for a plan (non-destructive to workouts). */
export async function replacePlanWeeks(
  planId: string,
  userId: string,
  weeks: PlanWeekInput[],
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM training_plan_weeks WHERE plan_id = $1`, [
      planId,
    ]);
    for (const w of weeks) {
      await client.query(
        `INSERT INTO training_plan_weeks (
           id, plan_id, user_id, week_number, start_date,
           phase, target_km, long_run_km, target_duration_min,
           long_run_duration_min, focus, coach_note, target_elevation_gain_m,
           training_phase_key, training_phase_title, training_phase_goal,
           training_phase_week, training_phase_weeks
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
           $14, $15, $16, $17, $18
         )`,
        [
          randomUUID(),
          planId,
          userId,
          w.weekNumber,
          w.startDate,
          w.phase,
          w.targetKm,
          w.longRunKm,
          w.targetDurationMin ?? null,
          w.longRunDurationMin ?? null,
          w.focus,
          w.coachNote,
          w.targetElevationGainM,
          w.trainingPhaseKey ?? null,
          w.trainingPhaseTitle ?? null,
          w.trainingPhaseGoal ?? null,
          w.trainingPhaseWeek ?? null,
          w.trainingPhaseWeeks ?? null,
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

/**
 * Append macro weeks to a plan WITHOUT deleting the existing ones — used to
 * extend a general plan with a new block after its current end, so the final
 * weeks are never truncated. Bumps total_weeks to the new last week number.
 */
export async function appendPlanWeeks(
  planId: string,
  userId: string,
  weeks: PlanWeekInput[],
) {
  if (weeks.length === 0) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const w of weeks) {
      await client.query(
        `INSERT INTO training_plan_weeks (
           id, plan_id, user_id, week_number, start_date,
           phase, target_km, long_run_km, target_duration_min,
           long_run_duration_min, focus, coach_note, target_elevation_gain_m,
           training_phase_key, training_phase_title, training_phase_goal,
           training_phase_week, training_phase_weeks
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
           $14, $15, $16, $17, $18
         )`,
        [
          randomUUID(),
          planId,
          userId,
          w.weekNumber,
          w.startDate,
          w.phase,
          w.targetKm,
          w.longRunKm,
          w.targetDurationMin ?? null,
          w.longRunDurationMin ?? null,
          w.focus,
          w.coachNote,
          w.targetElevationGainM,
          w.trainingPhaseKey ?? null,
          w.trainingPhaseTitle ?? null,
          w.trainingPhaseGoal ?? null,
          w.trainingPhaseWeek ?? null,
          w.trainingPhaseWeeks ?? null,
        ],
      );
    }
    const lastWeekNumber = weeks[weeks.length - 1].weekNumber;
    await client.query(
      `UPDATE training_plans SET total_weeks = $2, updated_at = NOW() WHERE id = $1`,
      [planId, lastWeekNumber],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export type PlanRollState = {
  planId: string;
  status: string;
  publishedThrough: string | null;
  structuredStartDate: string | null;
  phaseStrategySummary: string | null;
  phaseStrategyAudit: Record<string, unknown> | null;
};

export async function getPlanRollState(
  userId: string,
): Promise<PlanRollState | null> {
  const r = await pool.query<{
    id: string;
    status: string;
    published_through: string | Date | null;
    structured_start_date: string | Date | null;
    phase_strategy_summary: string | null;
    phase_strategy_audit: Record<string, unknown> | null;
  }>(
    `SELECT id, status, published_through, structured_start_date,
            phase_strategy_summary, phase_strategy_audit
     FROM training_plans WHERE user_id = $1
     ORDER BY updated_at DESC LIMIT 1`,
    [userId],
  );
  if (!r.rowCount || !r.rows[0]) {
    return null;
  }
  const row = r.rows[0];
  return {
    planId: row.id,
    status: row.status,
    publishedThrough:
      row.published_through instanceof Date
        ? row.published_through.toISOString().slice(0, 10)
        : row.published_through,
    structuredStartDate:
      row.structured_start_date instanceof Date
        ? row.structured_start_date.toISOString().slice(0, 10)
        : row.structured_start_date,
    phaseStrategySummary: row.phase_strategy_summary,
    phaseStrategyAudit: row.phase_strategy_audit,
  };
}

export async function getPlanWeeks(userId: string): Promise<PlanWeek[]> {
  const result = await pool.query<WeekRow>(
    `SELECT w.id, w.week_number, w.start_date, w.phase, w.target_km,
            w.long_run_km, w.target_duration_min, w.long_run_duration_min,
            w.target_elevation_gain_m, w.focus, w.coach_note,
            w.training_phase_key, w.training_phase_title, w.training_phase_goal,
            w.training_phase_week, w.training_phase_weeks
     FROM training_plan_weeks w
     JOIN training_plans p ON p.id = w.plan_id
     WHERE w.user_id = $1
       AND p.id = (
         SELECT id FROM training_plans WHERE user_id = $1
         ORDER BY updated_at DESC LIMIT 1
       )
     ORDER BY w.week_number ASC`,
    [userId],
  );
  return result.rows.map(mapWeek);
}
