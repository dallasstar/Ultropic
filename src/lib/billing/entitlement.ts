import { NextResponse } from "next/server";

import { type BillingRow, ensureBilling } from "./store";

export type EntitlementStatus =
  | "exempt" // billing-exempt (owner / comped) — never owes
  | "active" // paying subscriber
  | "past_due" // payment failed, still in grace
  | "pre_trial" // signed up but hasn't generated a plan yet — trial not started
  | "trialing" // within the free trial
  | "expired" // trial ended, no subscription
  | "canceled"; // subscription canceled

export type Entitlement = {
  hasAccess: boolean;
  status: EntitlementStatus;
  billingExempt: boolean;
  trialEndsAt: string | null;
  daysLeftInTrial: number | null;
};

const DAY_MS = 86_400_000;

export function entitlementFromRow(row: BillingRow): Entitlement {
  const base = {
    billingExempt: row.billingExempt,
    trialEndsAt: row.trialEndsAt,
  };

  if (row.billingExempt) {
    return { ...base, hasAccess: true, status: "exempt", daysLeftInTrial: null };
  }
  if (row.subscriptionStatus === "active") {
    return { ...base, hasAccess: true, status: "active", daysLeftInTrial: null };
  }
  if (row.subscriptionStatus === "past_due") {
    // Keep access during the dunning grace window; webhooks flip to canceled
    // once Stripe gives up retrying.
    return { ...base, hasAccess: true, status: "past_due", daysLeftInTrial: null };
  }
  if (row.subscriptionStatus === "canceled") {
    return { ...base, hasAccess: false, status: "canceled", daysLeftInTrial: 0 };
  }

  // No active subscription. The trial clock only exists once it's been started
  // (first plan generation). Before that the user has full access with no
  // countdown; after, it's the normal trialing/expired split.
  if (row.trialEndsAt === null) {
    return { ...base, hasAccess: true, status: "pre_trial", daysLeftInTrial: null };
  }
  const trialMs = new Date(row.trialEndsAt).getTime();
  const now = Date.now();
  if (trialMs > now) {
    return {
      ...base,
      hasAccess: true,
      status: "trialing",
      daysLeftInTrial: Math.max(1, Math.ceil((trialMs - now) / DAY_MS)),
    };
  }
  return { ...base, hasAccess: false, status: "expired", daysLeftInTrial: 0 };
}

/**
 * Resolve a user's current entitlement, creating their billing row + trial
 * clock on first touch. Phase 1 surfaces this but does not yet gate access.
 */
export async function getEntitlement(userId: string): Promise<Entitlement> {
  const row = await ensureBilling(userId);
  return entitlementFromRow(row);
}

/**
 * Entitlement check for API routes. Pages gate via the (app) layout redirect,
 * but a lapsed user with a live session could still hit spend/mutation routes
 * (coach chat, plan regeneration, sync) directly — this closes that. Returns a
 * 402 response to short-circuit with, or null when the user has access.
 */
export async function apiEntitlementGate(
  userId: string,
): Promise<NextResponse | null> {
  const entitlement = await getEntitlement(userId);
  if (entitlement.hasAccess) {
    return null;
  }
  return NextResponse.json(
    { error: "Your free trial has ended. Subscribe to keep training." },
    { status: 402 },
  );
}
