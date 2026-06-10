import { randomUUID } from "node:crypto";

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
};

type Row = {
  id: string;
  role: CoachRole;
  content: string;
  adaptations: CoachAdaptation[] | null;
  workout_id: string | null;
  created_at: Date;
};

function mapRow(row: Row): CoachMessage {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    adaptations: Array.isArray(row.adaptations) ? row.adaptations : null,
    workoutId: row.workout_id ?? null,
    createdAt: row.created_at.toISOString(),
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
       SELECT id, role, content, adaptations, workout_id, created_at
       FROM coach_messages
       WHERE user_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT $2
     ) recent
     ORDER BY created_at ASC, id ASC`,
    [userId, limit],
  );
  return result.rows.map(mapRow);
}

export async function addCoachMessage(
  userId: string,
  role: CoachRole,
  content: string,
  adaptations?: CoachAdaptation[] | null,
  workoutId?: string | null,
): Promise<CoachMessage> {
  const result = await pool.query<Row>(
    `INSERT INTO coach_messages (id, user_id, role, content, adaptations, workout_id)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)
     RETURNING id, role, content, adaptations, workout_id, created_at`,
    [
      randomUUID(),
      userId,
      role,
      content,
      adaptations && adaptations.length ? JSON.stringify(adaptations) : null,
      workoutId ?? null,
    ],
  );
  return mapRow(result.rows[0]);
}
