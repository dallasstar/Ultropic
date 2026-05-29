import { NextResponse } from "next/server";

import { markOnboardingCompleted } from "@/lib/dashboard/user-settings";
import { requireSession } from "@/lib/session";

export async function POST() {
  const session = await requireSession();
  await markOnboardingCompleted(session.user.id);
  return NextResponse.json({ ok: true });
}
