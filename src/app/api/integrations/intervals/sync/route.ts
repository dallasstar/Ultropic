import { NextResponse } from "next/server";

import { requireSession } from "@/lib/session";
import { getSyncState, syncIntervalsData } from "@/lib/intervals/sync";

export async function POST() {
  const session = await requireSession();
  const result = await syncIntervalsData(session.user.id, { force: true });
  const state = await getSyncState(session.user.id);

  return NextResponse.json({
    result,
    syncState: {
      lastSyncedAt: state?.lastSyncedAt?.toISOString() ?? null,
      lastSyncError: state?.lastSyncError ?? null,
    },
  });
}
