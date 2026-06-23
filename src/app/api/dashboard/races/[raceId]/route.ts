import { NextResponse } from "next/server";

import { apiEntitlementGate } from "@/lib/billing/entitlement";
import {
  deleteRace,
  getRaceById,
  getTrainingConfigurationByUserId,
  updateRace,
} from "@/lib/dashboard/user-settings";
import { parseRaceInput } from "@/lib/dashboard/race-validation";
import { requireSession } from "@/lib/session";
import {
  raceDateTouchesCurrentWindow,
  refreshCurrentWindowInBackground,
} from "@/lib/training-plans/calendar-sync";
import { assessRacePriorityPolicyForUser } from "@/lib/training-plans/race-priority-policy";
import { regeneratePlanInBackground } from "@/lib/training-plans/regen";

// Full-field update (the edit modal always sends the complete form), then the
// anchor is re-promoted by updateRace.
export async function PATCH(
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
  const parsed = parseRaceInput(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const current = await getRaceById(raceId);
  if (!current || current.userId !== session.user.id) {
    return NextResponse.json({ error: "Race not found." }, { status: 404 });
  }
  const training = await getTrainingConfigurationByUserId(session.user.id);
  const priorityPolicy = await assessRacePriorityPolicyForUser(
    session.user.id,
    parsed.value,
    {
      proposedRaceId: raceId,
      currentAnchorRaceId: training?.anchorRaceId ?? null,
      training,
    },
  );
  if (priorityPolicy.status !== "accepted") {
    return NextResponse.json(
      {
        error: priorityPolicy.message,
        code: "race_priority_conflict",
        racePriorityPolicy: priorityPolicy,
      },
      { status: 409 },
    );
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
  } else if (
    await raceDateTouchesCurrentWindow(
      session.user.id,
      current.raceDate,
      race.raceDate,
    )
  ) {
    await refreshCurrentWindowInBackground(session.user.id);
  }
  return NextResponse.json({ race });
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ raceId: string }> },
) {
  const session = await requireSession();
  const gate = await apiEntitlementGate(session.user.id);
  if (gate) return gate;

  const { raceId } = await params;
  const current = await getRaceById(raceId);
  // Removing the anchor race re-anchors to the next A (or general) → regenerate.
  const anchorChanged = await deleteRace(raceId, session.user.id);
  if (anchorChanged) {
    await regeneratePlanInBackground(session.user.id);
  } else if (
    current?.userId === session.user.id &&
    await raceDateTouchesCurrentWindow(session.user.id, current.raceDate)
  ) {
    await refreshCurrentWindowInBackground(session.user.id);
  }
  return NextResponse.json({ ok: true });
}
