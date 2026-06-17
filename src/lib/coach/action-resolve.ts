// Phase 4 — resolve a proposed/applied coach_action when the runner taps
// Accept / Dismiss / Undo on its thread card.
//
// Accept ordering matters for the "you can always undo" guarantee: we capture
// the before-snapshot as a pure READ first, then flip proposed→applied AND
// persist that snapshot in ONE atomic UPDATE, and only then mutate the plan. So
// a racing Undo can never observe status='applied' with an empty snapshot (the
// old bug), and a mutation that fails mid-way is still fully undo-able. The
// status flip doubles as the concurrency claim — only one accept wins, so the
// plan is never mutated twice. resolveAction must NOT hold withUserLock (the
// mutators take it themselves; nesting would deadlock per-connection locks).

import { randomUUID } from "node:crypto";

import {
  getCoachAction,
  type CoachActionStatus,
} from "@/lib/coach/agent";
import {
  easePlanInRange,
  pausePlanInRange,
  restoreWorkoutSnapshots,
  snapshotRange,
  type EaseMode,
  type WorkoutSnapshot,
} from "@/lib/coach/adapt";
import type { CoachAdaptation } from "@/lib/coach/store";
import {
  createNoRunWindow,
  deleteNoRunWindow,
} from "@/lib/dashboard/no-run-windows";
import { pool } from "@/lib/db";

export type ResolveVerb = "accept" | "dismiss" | "undo";

export type ResolveResult = {
  status: CoachActionStatus;
  adaptations?: CoachAdaptation[];
  noop?: boolean;
};

type BeforeSnapshot = {
  workouts?: WorkoutSnapshot[];
  noRunWindowId?: string;
};

/** Atomic claim: flip status from→to iff it's still `from`. Returns whether we won. */
async function claim(
  userId: string,
  id: string,
  from: CoachActionStatus,
  to: CoachActionStatus,
): Promise<boolean> {
  const r = await pool.query(
    `UPDATE coach_actions SET status = $4, resolved_at = NOW()
     WHERE id = $1 AND user_id = $2 AND status = $3`,
    [id, userId, from, to],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Atomic claim that ALSO persists the before-snapshot in the same UPDATE. */
async function claimWithSnapshot(
  userId: string,
  id: string,
  snapshot: BeforeSnapshot,
): Promise<boolean> {
  const r = await pool.query(
    `UPDATE coach_actions
     SET status = 'applied', resolved_at = NOW(), before_snapshot = $3::jsonb
     WHERE id = $1 AND user_id = $2 AND status = 'proposed'`,
    [id, userId, JSON.stringify(snapshot)],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Run the plan mutation a PROPOSED action describes (the accept winner only). */
async function runMutation(
  userId: string,
  tool: string,
  params: Record<string, unknown>,
  startDate: string,
  endDate: string,
  reason: string,
  noRunWindowId: string | undefined,
): Promise<CoachAdaptation[]> {
  if (tool === "ease_or_pause_plan" && params.action === "pause") {
    const r = await pausePlanInRange(userId, startDate, endDate, reason);
    // Pre-generated id is already in the snapshot, so Undo can delete the window
    // even if this create lands after a racing undo (ON CONFLICT DO NOTHING).
    await createNoRunWindow(userId, { id: noRunWindowId, startDate, endDate, reason });
    return r.adaptations;
  }
  if (tool === "offer_deload") {
    // A state-driven recovery week: strip intensity + cut volume. No no-run
    // window (it's scaled-down running, not a pause). Undo reuses the snapshot.
    const r = await easePlanInRange(userId, startDate, endDate, "deload", reason);
    return r.adaptations;
  }
  const mode: EaseMode =
    params.mode === "half_volume" ? "half_volume" : "quality_to_easy";
  const r = await easePlanInRange(userId, startDate, endDate, mode, reason);
  return r.adaptations;
}

/**
 * Apply / dismiss / undo a coach_action. Idempotent: a verb that no longer
 * matches the action's state returns `{ noop: true }` with the current status.
 */
export async function resolveAction(
  userId: string,
  actionId: string,
  verb: ResolveVerb,
): Promise<ResolveResult> {
  const action = await getCoachAction(userId, actionId);
  if (!action) return { status: "rejected", noop: true };

  const params = (action.params ?? {}) as Record<string, unknown>;

  if (verb === "dismiss") {
    const won = await claim(userId, actionId, "proposed", "rejected");
    return { status: "rejected", noop: !won };
  }

  if (verb === "accept") {
    if (action.status !== "proposed") {
      return { status: action.status, noop: true };
    }
    const startDate = typeof params.startDate === "string" ? params.startDate : "";
    const endDate = typeof params.endDate === "string" ? params.endDate : "";
    const reason =
      typeof params.reason === "string" ? params.reason : action.reason ?? "";
    const isPause =
      action.tool === "ease_or_pause_plan" && params.action === "pause";

    // 1. Capture the before-image (pure read). For a pause, mint the window id
    //    up front so it lives in the snapshot before the window is created.
    const workouts =
      startDate && endDate ? await snapshotRange(userId, startDate, endDate) : [];
    const noRunWindowId = isPause ? randomUUID() : undefined;
    const snapshot: BeforeSnapshot = {
      workouts,
      ...(noRunWindowId ? { noRunWindowId } : {}),
    };

    // 2. Atomically claim proposed→applied AND store the snapshot.
    const won = await claimWithSnapshot(userId, actionId, snapshot);
    if (!won) return { status: "applied", noop: true };

    // 3. Mutate (winner only). On failure the action stays applied with a valid
    //    snapshot, so the runner can still undo.
    let adaptations: CoachAdaptation[] = [];
    if (startDate && endDate) {
      try {
        adaptations = await runMutation(
          userId,
          action.tool,
          params,
          startDate,
          endDate,
          reason,
          noRunWindowId,
        );
      } catch {
        adaptations = [];
      }
    }
    return { status: "applied", adaptations };
  }

  // undo
  const won = await claim(userId, actionId, "applied", "undone");
  if (!won) return { status: action.status, noop: true };
  const snap = (action.beforeSnapshot ?? {}) as BeforeSnapshot;
  await restoreWorkoutSnapshots(userId, snap.workouts ?? []);
  if (snap.noRunWindowId) {
    await deleteNoRunWindow(userId, snap.noRunWindowId);
  }
  return { status: "undone" };
}
