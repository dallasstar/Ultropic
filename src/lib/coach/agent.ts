// Agent substrate for the agentic coach (Phase 0). Every tool that changes the
// plan/config records a coach_action (with a before-snapshot for one-tap Undo
// and a "why" for the runner), and durable facts about the athlete live in
// athlete_memory. The autonomy model is propose-and-accept by default, so most
// actions start 'proposed' and are resolved when the runner accepts.

import { randomUUID } from "node:crypto";

import { pool } from "@/lib/db";

export type CoachActionTier = 0 | 1 | 2;
export type CoachActionStatus =
  | "proposed"
  | "accepted"
  | "applied"
  | "undone"
  | "rejected";

export type CoachAction = {
  id: string;
  tool: string;
  tier: CoachActionTier;
  status: CoachActionStatus;
  reason: string | null;
  params: unknown;
  beforeSnapshot: unknown;
  createdAt: Date;
  resolvedAt: Date | null;
};

/**
 * The slim, client-safe projection of a coach_action surfaced as a thread card
 * (Accept / Dismiss / Undo). Structurally mirrored on the client in
 * coach-panel-context.tsx — keep the two in sync.
 */
export type CoachActionView = {
  id: string;
  tool: string;
  tier: CoachActionTier;
  status: CoachActionStatus;
  reason: string | null;
};

type CoachActionRow = {
  id: string;
  tool: string;
  tier: number;
  status: CoachActionStatus;
  reason: string | null;
  params: unknown;
  before_snapshot: unknown;
  created_at: Date;
  resolved_at: Date | null;
};

function mapAction(r: CoachActionRow): CoachAction {
  return {
    id: r.id,
    tool: r.tool,
    tier: (r.tier as CoachActionTier) ?? 1,
    status: r.status,
    reason: r.reason,
    params: r.params,
    beforeSnapshot: r.before_snapshot,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at,
  };
}

/** Log a coach action. Returns its id so the caller can resolve it later. */
export async function recordCoachAction(
  userId: string,
  action: {
    tool: string;
    tier: CoachActionTier;
    status?: CoachActionStatus;
    reason?: string | null;
    params?: unknown;
    beforeSnapshot?: unknown;
  },
): Promise<string> {
  const id = randomUUID();
  const status = action.status ?? "proposed";
  await pool.query(
    `INSERT INTO coach_actions
       (id, user_id, tool, tier, status, reason, params, before_snapshot, resolved_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb,
             CASE WHEN $5 = 'proposed' THEN NULL ELSE NOW() END)`,
    [
      id,
      userId,
      action.tool,
      action.tier,
      status,
      action.reason ?? null,
      action.params == null ? null : JSON.stringify(action.params),
      action.beforeSnapshot == null ? null : JSON.stringify(action.beforeSnapshot),
    ],
  );
  return id;
}

/** Move an action to a terminal/accepted state (accepted/applied/undone/rejected). */
export async function resolveCoachAction(
  userId: string,
  id: string,
  status: Exclude<CoachActionStatus, "proposed">,
): Promise<void> {
  await pool.query(
    `UPDATE coach_actions SET status = $3, resolved_at = NOW()
     WHERE id = $1 AND user_id = $2`,
    [id, userId, status],
  );
}

export async function listCoachActions(
  userId: string,
  limit = 20,
): Promise<CoachAction[]> {
  const r = await pool.query<CoachActionRow>(
    `SELECT id, tool, tier, status, reason, params, before_snapshot, created_at, resolved_at
     FROM coach_actions WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, limit],
  );
  return r.rows.map(mapAction);
}

/** Load one action (scoped to the user) — used by the accept/dismiss/undo routes. */
export async function getCoachAction(
  userId: string,
  id: string,
): Promise<CoachAction | null> {
  const r = await pool.query<CoachActionRow>(
    `SELECT id, tool, tier, status, reason, params, before_snapshot, created_at, resolved_at
     FROM coach_actions WHERE id = $1 AND user_id = $2`,
    [id, userId],
  );
  return r.rowCount ? mapAction(r.rows[0]) : null;
}

/**
 * Persist the before-snapshot for an action at the moment it is applied. For a
 * propose-and-accept action the live state is captured at ACCEPT time (not
 * propose time), so a plan that rolled forward in between is restored faithfully.
 */
export async function setActionBeforeSnapshot(
  userId: string,
  id: string,
  beforeSnapshot: unknown,
): Promise<void> {
  await pool.query(
    `UPDATE coach_actions SET before_snapshot = $3::jsonb
     WHERE id = $1 AND user_id = $2`,
    [id, userId, beforeSnapshot == null ? null : JSON.stringify(beforeSnapshot)],
  );
}

// ── Athlete memory ────────────────────────────────────────────────────────────

export type MemoryKind =
  | "fact"
  | "preference"
  | "constraint"
  | "injury"
  | "gear"
  | "route";

export type MemoryEntry = { key: string; value: string; kind: MemoryKind };

export async function getAthleteMemory(userId: string): Promise<MemoryEntry[]> {
  const r = await pool.query<{ key: string; value: string; kind: MemoryKind }>(
    `SELECT key, value, kind FROM athlete_memory WHERE user_id = $1 ORDER BY kind, key`,
    [userId],
  );
  return r.rows;
}

export async function setAthleteMemory(
  userId: string,
  key: string,
  value: string,
  kind: MemoryKind = "fact",
): Promise<void> {
  await pool.query(
    `INSERT INTO athlete_memory (user_id, key, value, kind, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (user_id, key)
       DO UPDATE SET value = EXCLUDED.value, kind = EXCLUDED.kind, updated_at = NOW()`,
    [userId, key, value, kind],
  );
}

export async function forgetAthleteMemory(
  userId: string,
  key: string,
): Promise<void> {
  await pool.query(`DELETE FROM athlete_memory WHERE user_id = $1 AND key = $2`, [
    userId,
    key,
  ]);
}

/** Render memory as compact lines for the coach's context window. */
export function renderAthleteMemory(entries: MemoryEntry[]): string {
  if (entries.length === 0) return "";
  return entries.map((e) => `- (${e.kind}) ${e.key}: ${e.value}`).join("\n");
}

// ── Daily subjective state (parsed from prose) ────────────────────────────────

export type DailyState = {
  date: string;
  sleepHours: number | null;
  sleepQuality: string | null;
  soreness: unknown;
  fatigueLevel: string | null;
  fatigueTrajectory: string | null;
  fatigueType: string | null;
  workStress: string | null;
  motivation: string | null;
  rpe: string | null;
  fueling: unknown;
  injurySeverity: string | null;
};

export type DailyStateInput = Partial<Omit<DailyState, "date">>;

/**
 * Upsert one day's parsed state. Only non-null fields overwrite — multiple
 * messages in a day accumulate (a morning "slept badly" + an afternoon "legs
 * sore" both stick) rather than the last write clobbering the rest.
 */
export async function upsertDailyState(
  userId: string,
  date: string,
  s: DailyStateInput,
  source: string,
  raw: string,
): Promise<void> {
  await pool.query(
    `INSERT INTO athlete_daily_state
       (user_id, date, sleep_hours, sleep_quality, soreness, fatigue_level,
        fatigue_trajectory, fatigue_type, work_stress, motivation, rpe, fueling,
        injury_severity, source, raw, updated_at)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,NOW())
     ON CONFLICT (user_id, date) DO UPDATE SET
       sleep_hours = COALESCE(EXCLUDED.sleep_hours, athlete_daily_state.sleep_hours),
       sleep_quality = COALESCE(EXCLUDED.sleep_quality, athlete_daily_state.sleep_quality),
       soreness = COALESCE(EXCLUDED.soreness, athlete_daily_state.soreness),
       fatigue_level = COALESCE(EXCLUDED.fatigue_level, athlete_daily_state.fatigue_level),
       fatigue_trajectory = COALESCE(EXCLUDED.fatigue_trajectory, athlete_daily_state.fatigue_trajectory),
       fatigue_type = COALESCE(EXCLUDED.fatigue_type, athlete_daily_state.fatigue_type),
       work_stress = COALESCE(EXCLUDED.work_stress, athlete_daily_state.work_stress),
       motivation = COALESCE(EXCLUDED.motivation, athlete_daily_state.motivation),
       rpe = COALESCE(EXCLUDED.rpe, athlete_daily_state.rpe),
       fueling = COALESCE(EXCLUDED.fueling, athlete_daily_state.fueling),
       injury_severity = COALESCE(EXCLUDED.injury_severity, athlete_daily_state.injury_severity),
       raw = EXCLUDED.raw,
       updated_at = NOW()`,
    [
      userId,
      date,
      s.sleepHours ?? null,
      s.sleepQuality ?? null,
      s.soreness == null ? null : JSON.stringify(s.soreness),
      s.fatigueLevel ?? null,
      s.fatigueTrajectory ?? null,
      s.fatigueType ?? null,
      s.workStress ?? null,
      s.motivation ?? null,
      s.rpe ?? null,
      s.fueling == null ? null : JSON.stringify(s.fueling),
      s.injurySeverity ?? null,
      source,
      raw,
    ],
  );
}

type DailyStateRow = {
  date: string | Date;
  sleep_hours: string | number | null;
  sleep_quality: string | null;
  soreness: unknown;
  fatigue_level: string | null;
  fatigue_trajectory: string | null;
  fatigue_type: string | null;
  work_stress: string | null;
  motivation: string | null;
  rpe: string | null;
  fueling: unknown;
  injury_severity: string | null;
};

export async function getRecentDailyState(
  userId: string,
  days = 10,
): Promise<DailyState[]> {
  const r = await pool.query<DailyStateRow>(
    `SELECT date, sleep_hours, sleep_quality, soreness, fatigue_level,
            fatigue_trajectory, fatigue_type, work_stress, motivation, rpe, fueling,
            injury_severity
     FROM athlete_daily_state
     WHERE user_id = $1 AND date >= CURRENT_DATE - ($2::int)
     ORDER BY date DESC`,
    [userId, days],
  );
  return r.rows.map((x) => ({
    date: x.date instanceof Date ? x.date.toISOString().slice(0, 10) : x.date,
    sleepHours:
      x.sleep_hours == null ? null : Number.parseFloat(String(x.sleep_hours)),
    sleepQuality: x.sleep_quality,
    soreness: x.soreness,
    fatigueLevel: x.fatigue_level,
    fatigueTrajectory: x.fatigue_trajectory,
    fatigueType: x.fatigue_type,
    workStress: x.work_stress,
    motivation: x.motivation,
    rpe: x.rpe,
    fueling: x.fueling,
    injurySeverity: x.injury_severity,
  }));
}
