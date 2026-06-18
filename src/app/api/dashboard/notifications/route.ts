import { NextResponse } from "next/server";

import {
  setCheckInFrequency,
  setCoachEmailPaused,
} from "@/lib/dashboard/user-settings";
import { requireSession } from "@/lib/session";

// The runner's coach-notification preferences: the email on/off toggle (this is
// the re-subscribe path the email unsubscribe link never offered back) and the
// proactive check-in cadence. No entitlement gate — a lapsed user must still be
// able to turn their own emails off (or back on). Shared settings with the
// in-chat set_notifications tool. Each field is optional → partial updates.
export async function POST(request: Request) {
  const session = await requireSession();
  const userId = session.user.id;

  const body = (await request.json().catch(() => null)) as {
    emailNotifications?: boolean;
    checkInFrequency?: string;
  } | null;
  if (!body) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  if (typeof body.emailNotifications === "boolean") {
    await setCoachEmailPaused(userId, !body.emailNotifications);
  }
  if (
    body.checkInFrequency === "weekly" ||
    body.checkInFrequency === "biweekly" ||
    body.checkInFrequency === "off"
  ) {
    await setCheckInFrequency(userId, body.checkInFrequency);
  }

  return NextResponse.json({ ok: true });
}
