import { NextResponse } from "next/server";

import { pool } from "@/lib/db";
import { requireSession } from "@/lib/session";

const ALLOWED = new Set(["planned", "completed", "skipped"]);

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as
    | { status?: string }
    | null;
  const status = body?.status;

  if (!status || !ALLOWED.has(status)) {
    return NextResponse.json({ error: "Invalid status." }, { status: 400 });
  }

  const result = await pool.query(
    `UPDATE training_plan_workouts
     SET status = $1, updated_at = NOW()
     WHERE id = $2 AND user_id = $3
     RETURNING id`,
    [status, id, session.user.id],
  );

  if (!result.rowCount) {
    return NextResponse.json({ error: "Workout not found." }, { status: 404 });
  }

  return NextResponse.json({ ok: true, status });
}
