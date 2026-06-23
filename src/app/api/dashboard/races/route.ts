import { NextResponse } from "next/server";

import { apiEntitlementGate } from "@/lib/billing/entitlement";
import {
  createRace,
  getRacesByUserId,
  getTrainingConfigurationByUserId,
} from "@/lib/dashboard/user-settings";
import { parseRaceInput } from "@/lib/dashboard/race-validation";
import { requireSession } from "@/lib/session";
import {
  raceDateTouchesCurrentWindow,
  refreshCurrentWindowInBackground,
} from "@/lib/training-plans/calendar-sync";
import { assessRacePriorityPolicyForUser } from "@/lib/training-plans/race-priority-policy";
import { regeneratePlanInBackground } from "@/lib/training-plans/regen";

export async function GET() {
  const session = await requireSession();
  const [races, training] = await Promise.all([
    getRacesByUserId(session.user.id),
    getTrainingConfigurationByUserId(session.user.id),
  ]);
  return NextResponse.json({ races, anchorRaceId: training?.anchorRaceId ?? null });
}

export async function POST(request: Request) {
  const session = await requireSession();
  const gate = await apiEntitlementGate(session.user.id);
  if (gate) return gate;

  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const parsed = parseRaceInput(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const training = await getTrainingConfigurationByUserId(session.user.id);
  const priorityPolicy = await assessRacePriorityPolicyForUser(
    session.user.id,
    parsed.value,
    { currentAnchorRaceId: training?.anchorRaceId ?? null, training },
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
  const { race, anchorChanged } = await createRace(session.user.id, parsed.value);
  // A new (or newly-nearest) A race re-periodizes the plan; a B/C race that
  // doesn't move the anchor changes nothing and regenerates nothing.
  if (anchorChanged) {
    await regeneratePlanInBackground(session.user.id);
  } else if (
    await raceDateTouchesCurrentWindow(session.user.id, parsed.value.raceDate)
  ) {
    await refreshCurrentWindowInBackground(session.user.id);
  }
  return NextResponse.json({ race });
}
