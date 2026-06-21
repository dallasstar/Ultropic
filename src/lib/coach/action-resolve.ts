// Phase 4 — resolve a proposed/applied coach_action when the runner taps
// Accept / Dismiss / Undo on its thread card.
//
// Accept does the WHOLE thing in ONE locked transaction: capture the
// before-image, claim proposed→applied (the status flip doubles as the
// concurrency claim — only one accept wins), and run the (transactional)
// mutation. Because the claim and the mutation share the same advisory-locked
// transaction, there is NO unlocked gap a racing undo or a background
// roll-forward could slip through, the before-snapshot is read under the same
// lock that mutates (so it always matches what changed), and any throw rolls
// the claim, the snapshot, and the writes back together — the action stays
// 'proposed', reported honestly as `error: 'mutation_failed'` so the card is a
// tappable retry rather than a false "done". Undo is symmetric: claim
// applied→undone AND restore the snapshot in one locked transaction. The slow
// Intervals republish runs AFTER the transaction commits (never under the lock).

import { randomUUID } from "node:crypto";

import {
  easePlanInRangeTx,
  pausePlanInRangeTx,
  restoreWorkoutSnapshotsTx,
  republishUserWindow,
  snapshotRangeTx,
  type EaseMode,
  type WorkoutSnapshot,
} from "@/lib/coach/adapt";
import { getCoachAction, type CoachActionStatus } from "@/lib/coach/agent";
import type { CoachAdaptation } from "@/lib/coach/store";
import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { pool, type Queryable } from "@/lib/db";
import { withUserLockAndTransaction } from "@/lib/locks";
import { todayInTimeZone } from "@/lib/time";

export type ResolveVerb = "accept" | "dismiss" | "undo";

export type ResolveResult = {
  status: CoachActionStatus;
  adaptations?: CoachAdaptation[];
  noop?: boolean;
  syncError?: string;
  // The mutation threw and rolled back — nothing changed, the action is still in
  // its prior state, and the client should offer a retry.
  error?: "mutation_failed";
};

type BeforeSnapshot = {
  workouts?: WorkoutSnapshot[];
  noRunWindowId?: string;
};

/** Atomic claim on the pool: flip status from→to iff it's still `from`. */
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

/** Claim proposed→applied AND persist the before-snapshot, on the tx client. */
async function claimWithSnapshotInTx(
  db: Queryable,
  userId: string,
  id: string,
  snapshot: BeforeSnapshot,
): Promise<boolean> {
  const r = await db.query(
    `UPDATE coach_actions
     SET status = 'applied', resolved_at = NOW(), before_snapshot = $3::jsonb
     WHERE id = $1 AND user_id = $2 AND status = 'proposed'`,
    [id, userId, JSON.stringify(snapshot)],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Atomic claim on the tx client: flip status from→to iff it's still `from`. */
async function claimInTx(
  db: Queryable,
  userId: string,
  id: string,
  from: CoachActionStatus,
  to: CoachActionStatus,
): Promise<boolean> {
  const r = await db.query(
    `UPDATE coach_actions SET status = $4, resolved_at = NOW()
     WHERE id = $1 AND user_id = $2 AND status = $3`,
    [id, userId, from, to],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * Run the plan mutation a PROPOSED action describes, on the caller's tx client
 * (so it commits/rolls back with the claim). The accept winner only.
 */
async function runMutationTx(
  db: Queryable,
  userId: string,
  tool: string,
  params: Record<string, unknown>,
  startDate: string,
  endDate: string,
  reason: string,
  noRunWindowId: string | undefined,
  today: string,
): Promise<CoachAdaptation[]> {
  if (tool === "ease_or_pause_plan" && params.action === "pause") {
    // The no-run window is created INSIDE the same tx (its id is pre-minted into
    // the Undo snapshot), so the rest-days + the window commit together.
    const r = await pausePlanInRangeTx(
      db,
      userId,
      startDate,
      endDate,
      reason,
      noRunWindowId,
      today,
      typeof params.reasonKind === "string"
        ? (params.reasonKind as "injury" | "illness" | "travel" | "life")
        : undefined,
    );
    return r.adaptations;
  }
  if (tool === "offer_deload") {
    // A state-driven recovery week: strip intensity + cut volume. No no-run
    // window (it's scaled-down running, not a pause). Undo reuses the snapshot.
    const mode: EaseMode =
      params.severity === "mild"
        ? "deload_mild"
        : params.severity === "severe"
          ? "deload_severe"
          : "deload";
    const r = await easePlanInRangeTx(
      db,
      userId,
      startDate,
      endDate,
      mode,
      reason,
      today,
    );
    return r.adaptations;
  }
  const mode: EaseMode =
    params.mode === "half_volume" ? "half_volume" : "quality_to_easy";
  const r = await easePlanInRangeTx(
    db,
    userId,
    startDate,
    endDate,
    mode,
    reason,
    today,
  );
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
    // For a pause, mint the window id up front so it lives in the snapshot before
    // the window is created (Undo can delete it even if the create lands late).
    const noRunWindowId = isPause ? randomUUID() : undefined;
    const today = todayInTimeZone(await getUserTimezone(userId));

    let outcome:
      | { kind: "applied"; adaptations: CoachAdaptation[] }
      | { kind: "lost" }
      | null;
    try {
      outcome = await withUserLockAndTransaction(
        userId,
        { blocking: true },
        async (client) => {
          const workouts =
            startDate && endDate
              ? await snapshotRangeTx(client, userId, startDate, endDate, today)
              : [];
          const snap: BeforeSnapshot = {
            workouts,
            ...(noRunWindowId ? { noRunWindowId } : {}),
          };
          const won = await claimWithSnapshotInTx(client, userId, actionId, snap);
          if (!won) return { kind: "lost" as const };
          const adaptations =
            startDate && endDate
              ? await runMutationTx(
                  client,
                  userId,
                  action.tool,
                  params,
                  startDate,
                  endDate,
                  reason,
                  noRunWindowId,
                  today,
                )
              : [];
          return { kind: "applied" as const, adaptations };
        },
      );
    } catch {
      // The whole tx rolled back — the claim never committed, so the action is
      // still 'proposed'. Report honestly; the card stays a tappable retry.
      return { status: "proposed", error: "mutation_failed" };
    }
    if (!outcome) return { status: "proposed", error: "mutation_failed" };
    if (outcome.kind === "lost") {
      // Another verb won the race — usually a competing accept (→ 'applied'),
      // but a same-instant dismiss leaves it 'rejected'. Report the real status.
      const cur = await getCoachAction(userId, actionId);
      return { status: cur?.status ?? "applied", noop: true };
    }
    // Re-sync to Intervals AFTER the tx commits + the lock releases. A pause can
    // create a no-run window with zero workout conversions — that still changes
    // which days publishWindow excludes, so republish on the window too.
    const sync =
      outcome.adaptations.length > 0 || noRunWindowId
        ? await republishUserWindow(userId)
        : undefined;
    return {
      status: "applied",
      adaptations: outcome.adaptations,
      ...(!sync || sync.ok ? {} : { syncError: sync.error }),
    };
  }

  // undo — claim applied→undone AND restore the snapshot in ONE locked tx. A
  // throw rolls both back, leaving the card 'applied' (still undo-able) rather
  // than a false "undone".
  if (action.status !== "applied") {
    return { status: action.status, noop: true };
  }
  const snap = (action.beforeSnapshot ?? {}) as BeforeSnapshot;
  let undo: { kind: "undone"; n: number } | { kind: "lost" } | null;
  try {
    undo = await withUserLockAndTransaction(
      userId,
      { blocking: true },
      async (client) => {
        const won = await claimInTx(client, userId, actionId, "applied", "undone");
        if (!won) return { kind: "lost" as const };
        const n = await restoreWorkoutSnapshotsTx(
          client,
          userId,
          snap.workouts ?? [],
          snap.noRunWindowId,
        );
        return { kind: "undone" as const, n };
      },
    );
  } catch {
    return { status: "applied", error: "mutation_failed" };
  }
  if (!undo) return { status: "applied", error: "mutation_failed" };
  if (undo.kind === "lost") {
    // A concurrent undo already terminalized the row — report its real status.
    const cur = await getCoachAction(userId, actionId);
    return { status: cur?.status ?? "undone", noop: true };
  }
  // Republish if workouts were restored OR a no-run window was deleted (the
  // deletion re-opens those days for publishWindow).
  const sync =
    undo.n > 0 || snap.noRunWindowId ? await republishUserWindow(userId) : undefined;
  return {
    status: "undone",
    ...(!sync || sync.ok ? {} : { syncError: sync.error }),
  };
}
