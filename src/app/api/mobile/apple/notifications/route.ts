import { NextResponse } from "next/server";

import {
  AppleIAPConfigError,
  recordAppleSubscription,
  verifyAppleNotification,
} from "@/lib/billing/apple";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as {
    signedPayload?: string;
  } | null;

  if (!body?.signedPayload) {
    return NextResponse.json({ error: "signedPayload is required" }, { status: 400 });
  }

  try {
    const { notification, verified } = await verifyAppleNotification(
      body.signedPayload,
    );
    if (verified) {
      await recordAppleSubscription({
        verified,
        notification: {
          signedPayload: body.signedPayload,
          notificationType: notification.notificationType ?? null,
          notificationSubtype: notification.subtype ?? null,
        },
      });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof AppleIAPConfigError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    console.error("[apple-iap notification]", error);
    return NextResponse.json(
      { error: "Could not verify App Store notification." },
      { status: 400 },
    );
  }
}
