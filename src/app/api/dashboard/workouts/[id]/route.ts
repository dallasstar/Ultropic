import { after, NextResponse } from "next/server";

import { apiEntitlementGate } from "@/lib/billing/entitlement";
import { parseAthleteState } from "@/lib/coach/state-parser";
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
  const gate = await apiEntitlementGate(userId);
  if (gate) return gate;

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
    const metrics = readMetrics(body?.metrics);
    const result = await logManualRun(userId, id, metrics);
    if (result === null) {
      return NextResponse.json({ error: "Workout not found." }, { status: 404 });
    }
    // Background: mine any free-text note for subjective state + durable facts
    // (best-effort, swallows its own errors). after() ties it to the request
    // lifecycle — more durable than a bare floating promise.
    if (metrics.notes?.trim()) {
      after(() => parseAthleteState(userId, metrics.notes ?? "", "run-note"));
    }
    return NextResponse.json({ ok: true, status });
  }

  // Undo ('planned') and skip ('skipped') share the cleanup: any manual
  // placeholder is removed; skipping also unlinks a synced run so the day
  // stops showing/counting completed stats (the run stays as self-directed).
  const found = await clearWorkoutCompletion(
    userId,
    id,
    status as "planned" | "skipped",
  );
  if (!found) {
    return NextResponse.json({ error: "Workout not found." }, { status: 404 });
  }
  return NextResponse.json({ ok: true, status });
}
