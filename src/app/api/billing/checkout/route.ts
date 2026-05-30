import { NextResponse } from "next/server";

import { ensureBilling, setSubscription } from "@/lib/billing/store";
import {
  appOrigin,
  getStripe,
  isStripeConfigured,
  STRIPE_PRICE_MONTHLY,
} from "@/lib/billing/stripe";
import { getSession } from "@/lib/session";

// Start a subscription: create (or reuse) the Stripe customer and hand the user
// off to hosted Checkout. No Stripe trial — our free period is the in-app
// 14-day trial, so subscribing means they start paying now.
export async function POST(req: Request) {
  if (!isStripeConfigured()) {
    return NextResponse.json({ error: "Billing is not configured" }, { status: 503 });
  }

  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const stripe = getStripe();
  const billing = await ensureBilling(session.user.id);

  let customerId = billing.stripeCustomerId;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: session.user.email ?? undefined,
      name: session.user.name ?? undefined,
      metadata: { userId: session.user.id },
    });
    customerId = customer.id;
    await setSubscription(session.user.id, { stripeCustomerId: customerId });
  }

  const origin = appOrigin(req);
  const checkout = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: customerId,
    client_reference_id: session.user.id,
    line_items: [{ price: STRIPE_PRICE_MONTHLY, quantity: 1 }],
    subscription_data: { metadata: { userId: session.user.id } },
    allow_promotion_codes: true,
    success_url: `${origin}/today?checkout=success`,
    cancel_url: `${origin}/dashboard?checkout=cancel`,
  });

  return NextResponse.json({ url: checkout.url });
}
