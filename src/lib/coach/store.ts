import { randomUUID } from "node:crypto";

import type {
  CoachActionStatus,
  CoachActionTier,
  CoachActionView,
} from "@/lib/coach/agent";
import { pool } from "@/lib/db";

export type CoachRole = "user" | "coach";

export type CoachAdaptation = { date: string; summary: string };

export type CoachMessage = {
  id: string;
  role: CoachRole;
  content: string;
  adaptations: CoachAdaptation[] | null;
  workoutId: string | null;
  createdAt: string;
  // The action proposed/applied on this message (joined from coach_actions), so
  // an Accept/Dismiss/Undo card hydrates on reload + other devices.
  action: CoachActionView | null;
};

type Row = {
  id: string;
  role: CoachRole;
  content: string;
  adaptations: CoachAdaptation[] | null;
  workout_id: string | null;
  created_at: Date;
  action_id: string | null;
  action_tool: string | null;
  action_tier: number | null;
  action_status: CoachActionStatus | null;
  action_reason: string | null;
};

function mapRow(row: Row): CoachMessage {
  const action: CoachActionView | null =
    row.action_id && row.action_tool && row.action_status
      ? {
          id: row.action_id,
          tool: row.action_tool,
          tier: (row.action_tier ?? 1) as CoachActionTier,
          status: row.action_status,
          reason: row.action_reason,
        }
      : null;
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    adaptations: Array.isArray(row.adaptations) ? row.adaptations : null,
    workoutId: row.workout_id ?? null,
    createdAt: row.created_at.toISOString(),
    action,
  };
}

export async function getCoachMessages(
  userId: string,
  limit = 200,
): Promise<CoachMessage[]> {
  // The most recent `limit` messages, returned oldest-first for display and
  // LLM input. The inner DESC pick matters: a plain ASC LIMIT pinned the
  // thread to the FIRST N messages ever, so once history outgrew the limit the
  // coach lost all recent context and the panel stopped showing new messages.
  const result = await pool.query<Row>(
    `SELECT * FROM (
       SELECT cm.id, cm.role, cm.content, cm.adaptations, cm.workout_id,
              cm.created_at, cm.action_id,
              ca.tool AS action_tool, ca.tier AS action_tier,
              ca.status AS action_status, ca.reason AS action_reason
       FROM coach_messages cm
       LEFT JOIN coach_actions ca ON ca.id = cm.action_id
       WHERE cm.user_id = $1
       ORDER BY cm.created_at DESC, cm.id DESC
       LIMIT $2
     ) recent
     ORDER BY created_at ASC, id ASC`,
    [userId, limit],
  );
  return result.rows.map(mapRow);
}

/**
 * Persist the adaptations onto the message that surfaced an action, so the
 * "Plan updated" chip survives a reload after a propose→accept (where the
 * adaptations are only computed at accept time, not when the message was first
 * written). Keyed by action_id.
 */
export async function setMessageAdaptations(
  userId: string,
  actionId: string,
  adaptations: CoachAdaptation[],
): Promise<void> {
  await pool.query(
    `UPDATE coach_messages SET adaptations = $3::jsonb
     WHERE user_id = $1 AND action_id = $2`,
    [userId, actionId, adaptations.length ? JSON.stringify(adaptations) : null],
  );
}

export async function addCoachMessage(
  userId: string,
  role: CoachRole,
  content: string,
  adaptations?: CoachAdaptation[] | null,
  workoutId?: string | null,
  actionId?: string | null,
): Promise<CoachMessage> {
  const result = await pool.query<Row>(
    `INSERT INTO coach_messages (id, user_id, role, content, adaptations, workout_id, action_id)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
     RETURNING id, role, content, adaptations, workout_id, created_at, action_id,
       NULL::text AS action_tool, NULL::smallint AS action_tier,
       NULL::text AS action_status, NULL::text AS action_reason`,
    [
      randomUUID(),
      userId,
      role,
      content,
      adaptations && adaptations.length ? JSON.stringify(adaptations) : null,
      workoutId ?? null,
      actionId ?? null,
    ],
  );
  return mapRow(result.rows[0]);
}
