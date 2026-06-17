import { NextResponse } from "next/server";

import {
  createRace,
  getRacesByUserId,
  getTrainingConfigurationByUserId,
} from "@/lib/dashboard/user-settings";
import { parseRaceInput } from "@/lib/dashboard/race-validation";
import { requireSession } from "@/lib/session";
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
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const parsed = parseRaceInput(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const { race, anchorChanged } = await createRace(session.user.id, parsed.value);
  // A new (or newly-nearest) A race re-periodizes the plan; a B/C race that
  // doesn't move the anchor changes nothing and regenerates nothing.
  if (anchorChanged) {
    await regeneratePlanInBackground(session.user.id);
  }
  return NextResponse.json({ race });
}
