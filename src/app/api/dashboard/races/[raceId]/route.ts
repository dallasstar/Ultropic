import { NextResponse } from "next/server";

import { deleteRace, updateRace } from "@/lib/dashboard/user-settings";
import { parseRaceInput } from "@/lib/dashboard/race-validation";
import { requireSession } from "@/lib/session";
import { regeneratePlanInBackground } from "@/lib/training-plans/regen";

// Full-field update (the edit modal always sends the complete form), then the
// anchor is re-promoted by updateRace.
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ raceId: string }> },
) {
  const session = await requireSession();
  const { raceId } = await params;
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const parsed = parseRaceInput(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const { race, anchorChanged } = await updateRace(
    raceId,
    session.user.id,
    parsed.value,
  );
  if (!race) {
    return NextResponse.json({ error: "Race not found." }, { status: 404 });
  }
  // Editing the anchor race's date/distance/etc. re-periodizes the plan.
  if (anchorChanged) {
    await regeneratePlanInBackground(session.user.id);
  }
  return NextResponse.json({ race });
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ raceId: string }> },
) {
  const session = await requireSession();
  const { raceId } = await params;
  // Removing the anchor race re-anchors to the next A (or general) → regenerate.
  const anchorChanged = await deleteRace(raceId, session.user.id);
  if (anchorChanged) {
    await regeneratePlanInBackground(session.user.id);
  }
  return NextResponse.json({ ok: true });
}
