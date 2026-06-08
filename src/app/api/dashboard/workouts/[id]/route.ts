import { NextResponse } from "next/server";

import { pool } from "@/lib/db";
import {
  clearWorkoutCompletion,
  logManualRun,
  type ManualRunInput,
} from "@/lib/runs/manual";
import { requireSession } from "@/lib/session";

const ALLOWED = new Set(["planned", "completed", "skipped"]);

function readMetrics(raw: unknown): ManualRunInput {
  const m = (raw ?? {}) as Record<string, unknown>;
  const n = (v: unknown): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const x = typeof v === "number" ? v : Number(v);
    return Number.isFinite(x) ? x : null;
  };
  return {
    distanceKm: n(m.distanceKm),
    durationMin: n(m.durationMin),
    elevationGainM: n(m.elevationGainM),
    avgHr: n(m.avgHr),
    rpe: n(m.rpe),
    notes: typeof m.notes === "string" ? m.notes : null,
  };
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  const userId = session.user.id;
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as
    | { status?: string; metrics?: unknown }
    | null;
  const status = body?.status;

  if (!status || !ALLOWED.has(status)) {
    return NextResponse.json({ error: "Invalid status." }, { status: 400 });
  }

  // Mark complete — with optional hand-entered metrics. logManualRun owns the
  // status flip + activity row (and never clobbers a real synced run).
  if (status === "completed") {
    const result = await logManualRun(userId, id, readMetrics(body?.metrics));
    if (result === null) {
      return NextResponse.json({ error: "Workout not found." }, { status: 404 });
    }
    return NextResponse.json({ ok: true, status });
  }

  // Undo — clears completion and removes any manual placeholder so it can't
  // reappear (a real synced run is left intact, just un-completed).
  if (status === "planned") {
    await clearWorkoutCompletion(userId, id);
    return NextResponse.json({ ok: true, status });
  }

  const result = await pool.query(
    `UPDATE training_plan_workouts
     SET status = $1, updated_at = NOW()
     WHERE id = $2 AND user_id = $3
     RETURNING id`,
    [status, id, userId],
  );

  if (!result.rowCount) {
    return NextResponse.json({ error: "Workout not found." }, { status: 404 });
  }

  return NextResponse.json({ ok: true, status });
}
