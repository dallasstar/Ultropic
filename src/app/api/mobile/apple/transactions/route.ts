import { NextResponse } from "next/server";

import {
  AppleIAPConfigError,
  DuplicateAppleSubscriptionError,
  recordAppleSubscription,
  verifyAppleTransaction,
} from "@/lib/billing/apple";
import { getEntitlement } from "@/lib/billing/entitlement";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const session = await requireSession();
  const body = (await req.json().catch(() => null)) as {
    signedTransactionInfo?: string;
    signedRenewalInfo?: string | null;
  } | null;

  if (!body?.signedTransactionInfo) {
    return NextResponse.json(
      { error: "signedTransactionInfo is required" },
      { status: 400 },
    );
  }

  try {
    const verified = await verifyAppleTransaction(
      body.signedTransactionInfo,
      body.signedRenewalInfo ?? null,
    );
    await recordAppleSubscription({ userId: session.user.id, verified });
    return NextResponse.json({
      ok: true,
      entitlement: await getEntitlement(session.user.id),
    });
  } catch (error) {
    if (error instanceof DuplicateAppleSubscriptionError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof AppleIAPConfigError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    console.error("[apple-iap transaction]", error);
    return NextResponse.json(
      { error: "Could not verify App Store transaction." },
      { status: 400 },
    );
  }
}
