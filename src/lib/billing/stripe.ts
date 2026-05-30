import Stripe from "stripe";

import type { SubscriptionStatus } from "./store";

let client: Stripe | null = null;

/** Lazily-constructed Stripe client. Throws if the secret key is missing. */
export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error("STRIPE_SECRET_KEY is not set");
  }
  if (!client) {
    client = new Stripe(key);
  }
  return client;
}

/** The SGD 10/month recurring price id (sandbox or live, set per environment). */
export const STRIPE_PRICE_MONTHLY = process.env.STRIPE_PRICE_MONTHLY ?? "";

/** True when both the API key and price are configured (otherwise routes 503). */
export function isStripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY && STRIPE_PRICE_MONTHLY);
}

/** Map a Stripe subscription status onto our simplified lifecycle. */
export function mapSubscriptionStatus(
  status: Stripe.Subscription.Status,
): SubscriptionStatus {
  switch (status) {
    case "active":
    case "trialing":
      return "active";
    case "past_due":
    case "unpaid":
      return "past_due";
    case "canceled":
    case "incomplete_expired":
      return "canceled";
    default:
      // incomplete, paused, etc. — not yet entitled.
      return "none";
  }
}

/** Resolve the app's base URL for Checkout/Portal redirects. */
export function appOrigin(req: Request): string {
  return (
    req.headers.get("origin") ??
    process.env.NEXT_PUBLIC_APP_URL ??
    "https://ultropic.com"
  );
}
