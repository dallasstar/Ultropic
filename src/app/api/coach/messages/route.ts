import { NextResponse } from "next/server";

import { getCoachMessages } from "@/lib/coach/store";
import { requireSession } from "@/lib/session";

// Read the coach thread — used by the omnipresent panel to load/refresh
// messages on open (the /coach page server-loads them directly).
export async function GET() {
  const session = await requireSession();
  const messages = await getCoachMessages(session.user.id);
  return NextResponse.json({ messages });
}
