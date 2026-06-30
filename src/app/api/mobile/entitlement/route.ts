import { NextResponse } from "next/server";

import { getEntitlement } from "@/lib/billing/entitlement";
import { requireSession } from "@/lib/session";

export async function GET() {
  const session = await requireSession();
  return NextResponse.json({ entitlement: await getEntitlement(session.user.id) });
}
