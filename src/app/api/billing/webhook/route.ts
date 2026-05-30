import { NextResponse } from "next/server";
import type Stripe from "stripe";

import { getUserIdByStripeCustomer, setSubscription } from "@/lib/billing/store";
import { getStripe, mapSubscriptionStatus } from "@/lib/billing/stripe";

export const runtime = "nodejs";

// Resolve the period-end timestamp across Stripe API versions (top-level on
// older versions, on the first item on newer ones).
function periodEndIso(sub: Stripe.Subscription): string | null {
  const top = (sub as unknown as { current_period_end?: number })
    .current_period_end;
  const itemEnd = sub.items?.data?.[0]?.current_period_end;
  const secs = top ?? itemEnd;
  return typeof secs === "number" ? new Date(secs * 1000).toISOString() : null;
}

async function userIdFor(
  customer: string | null,
  metaUserId?: string | null,
): Promise<string | null> {
  if (metaUserId) {
    return metaUserId;
  }
  return customer ? getUserIdByStripeCustomer(customer) : null;
}

export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "Not configured" }, { status: 503 });
  }

  const signature = req.headers.get("stripe-signature");
  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  const body = await req.text();
  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(body, signature, secret);
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  switch (event.type) {
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const sub = event.data.object;
      const userId = await userIdFor(
        typeof sub.customer === "string" ? sub.customer : sub.customer.id,
        sub.metadata?.userId,
      );
      if (userId) {
        await setSubscription(userId, {
          stripeSubscriptionId: sub.id,
          subscriptionStatus:
            event.type === "customer.subscription.deleted"
              ? "canceled"
              : mapSubscriptionStatus(sub.status),
          currentPeriodEnd: periodEndIso(sub),
        });
      }
      break;
    }
    case "invoice.payment_failed": {
      const invoice = event.data.object;
      const customer =
        typeof invoice.customer === "string"
          ? invoice.customer
          : (invoice.customer?.id ?? null);
      const userId = await userIdFor(customer);
      if (userId) {
        await setSubscription(userId, { subscriptionStatus: "past_due" });
      }
      break;
    }
    default:
      break;
  }

  return NextResponse.json({ received: true });
}
