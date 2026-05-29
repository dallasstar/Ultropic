import { randomUUID } from "node:crypto";

import { pool } from "@/lib/db";

export type CoachRole = "user" | "coach";

export type CoachMessage = {
  id: string;
  role: CoachRole;
  content: string;
  createdAt: string;
};

type Row = {
  id: string;
  role: CoachRole;
  content: string;
  created_at: Date;
};

function mapRow(row: Row): CoachMessage {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    createdAt: row.created_at.toISOString(),
  };
}

export async function getCoachMessages(
  userId: string,
  limit = 200,
): Promise<CoachMessage[]> {
  const result = await pool.query<Row>(
    `SELECT id, role, content, created_at
     FROM coach_messages
     WHERE user_id = $1
     ORDER BY created_at ASC
     LIMIT $2`,
    [userId, limit],
  );
  return result.rows.map(mapRow);
}

export async function addCoachMessage(
  userId: string,
  role: CoachRole,
  content: string,
): Promise<CoachMessage> {
  const result = await pool.query<Row>(
    `INSERT INTO coach_messages (id, user_id, role, content)
     VALUES ($1, $2, $3, $4)
     RETURNING id, role, content, created_at`,
    [randomUUID(), userId, role, content],
  );
  return mapRow(result.rows[0]);
}
