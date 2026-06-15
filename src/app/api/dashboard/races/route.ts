import { NextResponse } from "next/server";

import {
  createRace,
  getRacesByUserId,
  getTrainingConfigurationByUserId,
} from "@/lib/dashboard/user-settings";
import { parseRaceInput } from "@/lib/dashboard/race-validation";
import { requireSession } from "@/lib/session";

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
  const race = await createRace(session.user.id, parsed.value);
  return NextResponse.json({ race });
}
