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

/**
 * Mark every still-unseen coach message for a user as delivered (notified). Call
 * when the runner is demonstrably looking at the app (a page load) — they have
 * the messages in-app, so the sweep must NOT also email them. Returns the count.
 */
export async function markCoachMessagesSeen(userId: string): Promise<number> {
  const r = await pool.query(
    `UPDATE coach_messages SET delivered_at = NOW()
     WHERE user_id = $1 AND role = 'coach' AND delivered_at IS NULL`,
    [userId],
  );
  return r.rowCount ?? 0;
}

/** The newest coach message the runner hasn't been notified of yet, if any. */
export async function getNewestUndeliveredCoachMessage(
  userId: string,
): Promise<{ id: string; content: string } | null> {
  const r = await pool.query<{ id: string; content: string }>(
    `SELECT id, content FROM coach_messages
     WHERE user_id = $1 AND role = 'coach' AND delivered_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [userId],
  );
  return r.rowCount ? r.rows[0] : null;
}

/**
 * Atomically CLAIM the newest unseen coach message (stamp delivered_at) and
 * return it — the single statement closes the race with a concurrent page-load
 * markCoachMessagesSeen: whichever UPDATE commits first wins the row, the other
 * sees delivered_at no longer NULL and claims nothing. The sweep uses this so it
 * never emails a message the runner just saw in-app. Reverted if the send fails.
 */
export async function claimNewestUndeliveredCoachMessage(
  userId: string,
): Promise<{ id: string; content: string } | null> {
  const r = await pool.query<{ id: string; content: string }>(
    `UPDATE coach_messages SET delivered_at = NOW()
     WHERE id = (
       SELECT id FROM coach_messages
       WHERE user_id = $1 AND role = 'coach' AND delivered_at IS NULL
       ORDER BY created_at DESC LIMIT 1
     )
     AND delivered_at IS NULL
     RETURNING id, content`,
    [userId],
  );
  return r.rowCount ? r.rows[0] : null;
}

/** Undo a claim (e.g. the email send failed) so the message is retried later. */
export async function revertCoachMessageDelivery(id: string): Promise<void> {
  await pool.query(
    `UPDATE coach_messages SET delivered_at = NULL WHERE id = $1`,
    [id],
  );
}

/** Mark a user's remaining undelivered coach messages delivered (backlog clear). */
export async function markCoachMessagesDelivered(userId: string): Promise<number> {
  return markCoachMessagesSeen(userId);
}
