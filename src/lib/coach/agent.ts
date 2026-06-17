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
