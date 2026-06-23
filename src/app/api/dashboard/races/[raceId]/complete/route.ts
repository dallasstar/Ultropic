import { NextResponse } from "next/server";

import { apiEntitlementGate } from "@/lib/billing/entitlement";
import { completeRace } from "@/lib/dashboard/user-settings";
import { numOrNull } from "@/lib/dashboard/race-validation";
import { requireSession } from "@/lib/session";
import {
  raceDateTouchesCurrentWindow,
  refreshCurrentWindowInBackground,
} from "@/lib/training-plans/calendar-sync";
import { regeneratePlanInBackground } from "@/lib/training-plans/regen";

// Mark a race completed (a finish) or skipped (incl. a DNF, carrying a partial
// result_distance), with optional result time/distance. Re-anchors after.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ raceId: string }> },
) {
  const session = await requireSession();
  const gate = await apiEntitlementGate(session.user.id);
  if (gate) return gate;

  const { raceId } = await params;
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;

  const status = body?.status === "skipped" ? "skipped" : "completed";
  const t = numOrNull(body?.resultTimeMinutes);
  const resultTimeMinutes = t != null && t > 0 ? Math.min(Math.round(t), 3000) : null;
  const d = numOrNull(body?.resultDistance);
  const resultDistance = d != null && d > 0 ? Math.min(d, 1000) : null;

  const { race, anchorChanged } = await completeRace(raceId, session.user.id, {
    status,
    resultTimeMinutes,
    resultDistance,
  });
  if (!race) {
    return NextResponse.json({ error: "Race not found." }, { status: 404 });
  }
  // Finishing the anchor race re-anchors to the next goal → regenerate for it.
  if (anchorChanged) {
    await regeneratePlanInBackground(session.user.id);
  } else if (await raceDateTouchesCurrentWindow(session.user.id, race.raceDate)) {
    await refreshCurrentWindowInBackground(session.user.id);
  }
  return NextResponse.json({ race });
}
