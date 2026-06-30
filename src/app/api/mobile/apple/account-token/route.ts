import { NextResponse } from "next/server";

import { ensureAppleAppAccountToken } from "@/lib/billing/store";
import { requireSession } from "@/lib/session";

export async function GET() {
  const session = await requireSession();
  const appAccountToken = await ensureAppleAppAccountToken(session.user.id);
  return NextResponse.json({ appAccountToken });
}
