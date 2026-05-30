import { NextResponse } from "next/server";

import { ensureBilling } from "@/lib/billing/store";
import { appOrigin, getStripe, isStripeConfigured } from "@/lib/billing/stripe";
import { getSession } from "@/lib/session";

// Send the user to the Stripe-hosted Customer Portal to update card, view
// invoices, or cancel — no billing UI to build or maintain ourselves.
export async function POST(req: Request) {
  if (!isStripeConfigured()) {
    return NextResponse.json({ error: "Billing is not configured" }, { status: 503 });
  }

  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const billing = await ensureBilling(session.user.id);
  if (!billing.stripeCustomerId) {
    return NextResponse.json(
      { error: "No billing account yet" },
      { status: 400 },
    );
  }

  const portal = await getStripe().billingPortal.sessions.create({
    customer: billing.stripeCustomerId,
    return_url: `${appOrigin(req)}/dashboard`,
  });

  return NextResponse.json({ url: portal.url });
}
