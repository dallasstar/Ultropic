import { NextResponse } from "next/server";

import { apiEntitlementGate } from "@/lib/billing/entitlement";
import { requireSession } from "@/lib/session";
import { getSyncState, syncIntervalsData } from "@/lib/intervals/sync";
import { matchCompletedActivities } from "@/lib/training-plans/match-activities";

export async function POST() {
  const session = await requireSession();
  const gate = await apiEntitlementGate(session.user.id);
  if (gate) return gate;
  const result = await syncIntervalsData(session.user.id, { force: true });
  // Reconcile planned workouts against the freshly synced activities so a run
  // that just landed (or was uploaded for a past day) flips to completed right
  // away. Best-effort — never fail the sync response on it; post-run feedback
  // then generates via the layout's after() on the page refresh.
  try {
    await matchCompletedActivities(session.user.id);
  } catch {
    // ignore — the next dashboard load reconciles too
  }
  const state = await getSyncState(session.user.id);

  return NextResponse.json({
    result,
    syncState: {
      lastSyncedAt: state?.lastSyncedAt?.toISOString() ?? null,
      lastSyncError: state?.lastSyncError ?? null,
    },
  });
}
