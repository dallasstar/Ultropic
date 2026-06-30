import { randomUUID } from "node:crypto";

import { checkDeletionTombstone } from "@/lib/billing/deletion-tombstone";
import { pool } from "@/lib/db";

// Stripe subscription lifecycle states we track. Trial is NOT a status here —
// it is derived from trialEndsAt (see entitlement.ts).
export type SubscriptionStatus = "none" | "active" | "past_due" | "canceled";

export type BillingRow = {
  userId: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  subscriptionStatus: SubscriptionStatus;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  billingExempt: boolean;
  appleAppAccountToken: string | null;
};

// Free-trial length for the reverse-trial model.
export const TRIAL_DAYS = 14;

type BillingRowRaw = {
  user_id: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  subscription_status: string;
  trial_started_at: Date | string | null;
  trial_ends_at: Date | string | null;
  current_period_end: Date | string | null;
  billing_exempt: boolean;
  apple_app_account_token: string | null;
};

const COLUMNS = `user_id, stripe_customer_id, stripe_subscription_id,
  subscription_status, trial_started_at, trial_ends_at, current_period_end,
  billing_exempt, apple_app_account_token`;

function toIso(value: Date | string | null): string | null {
  if (value === null) {
    return null;
  }
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapRow(row: BillingRowRaw): BillingRow {
  const status = row.subscription_status as SubscriptionStatus;
  return {
    userId: row.user_id,
    stripeCustomerId: row.stripe_customer_id,
    stripeSubscriptionId: row.stripe_subscription_id,
    subscriptionStatus: status,
    trialStartedAt: toIso(row.trial_started_at),
    trialEndsAt: toIso(row.trial_ends_at),
    currentPeriodEnd: toIso(row.current_period_end),
    billingExempt: row.billing_exempt,
    appleAppAccountToken: row.apple_app_account_token,
  };
}

export async function getBillingRow(userId: string): Promise<BillingRow | null> {
  const result = await pool.query<BillingRowRaw>(
    `SELECT ${COLUMNS} FROM user_billing WHERE user_id = $1`,
    [userId],
  );
  return result.rows[0] ? mapRow(result.rows[0]) : null;
}

/**
 * Returns the user's billing row, creating it on first touch but WITHOUT
 * starting the trial clock (trial_ends_at stays NULL = "pre-trial"). The 14-day
 * clock only starts when the user generates their first plan (see startTrial),
 * so they aren't burning trial days just browsing the empty app or doing the
 * onboarding survey.
 */
export async function ensureBilling(userId: string): Promise<BillingRow> {
  const existing = await getBillingRow(userId);
  if (existing) {
    return existing;
  }

  const inserted = await pool.query<BillingRowRaw>(
    `INSERT INTO user_billing (user_id)
     VALUES ($1)
     ON CONFLICT (user_id) DO NOTHING
     RETURNING ${COLUMNS}`,
    [userId],
  );
  if (inserted.rows[0]) {
    return mapRow(inserted.rows[0]);
  }

  // Lost a race with a concurrent request that created the row first.
  const row = await getBillingRow(userId);
  if (!row) {
    throw new Error(`Failed to ensure billing row for user ${userId}`);
  }
  return row;
}

/**
 * Start the free-trial clock if it hasn't started yet. Idempotent: only sets
 * trial_ends_at when it is still NULL, so it can be called on every plan
 * generation without ever resetting an in-progress or finished trial. Called the
 * first time a user generates a plan — the aha-moment, not signup.
 *
 * Anti-abuse: if this email was deleted within the last 6 months AND had already
 * consumed a trial, we DON'T grant a fresh one — we carry over the prior trial's
 * end date. Crucially we set a concrete timestamp (never leave it NULL, which is
 * the pre_trial state = unlimited access): an exhausted trial → "expired" now;
 * a mid-trial deletion → exactly the days that were left.
 */
export async function startTrial(userId: string): Promise<void> {
  await ensureBilling(userId);

  const tombstone = await tombstoneForUser(userId);
  if (tombstone?.lastTrialEndedAt) {
    await pool.query(
      `UPDATE user_billing
       SET trial_started_at = now(),
           trial_ends_at = $2,
           updated_at = now()
       WHERE user_id = $1 AND trial_ends_at IS NULL`,
      [userId, tombstone.lastTrialEndedAt],
    );
    return;
  }

  await pool.query(
    `UPDATE user_billing
     SET trial_started_at = now(),
         trial_ends_at = now() + make_interval(days => $2),
         updated_at = now()
     WHERE user_id = $1 AND trial_ends_at IS NULL`,
    [userId, TRIAL_DAYS],
  );
}

async function tombstoneForUser(userId: string) {
  const res = await pool.query<{ email: string }>(
    `SELECT email FROM "user" WHERE id = $1`,
    [userId],
  );
  const email = res.rows[0]?.email;
  return email ? checkDeletionTombstone(email) : null;
}

/** Sync Stripe subscription state back into our model (used by webhooks later). */
export async function setSubscription(
  userId: string,
  fields: {
    stripeCustomerId?: string | null;
    stripeSubscriptionId?: string | null;
    subscriptionStatus?: SubscriptionStatus;
    currentPeriodEnd?: string | null;
  },
): Promise<void> {
  await pool.query(
    `UPDATE user_billing SET
       stripe_customer_id = COALESCE($2, stripe_customer_id),
       stripe_subscription_id = COALESCE($3, stripe_subscription_id),
       subscription_status = COALESCE($4, subscription_status),
       current_period_end = COALESCE($5, current_period_end),
       updated_at = now()
     WHERE user_id = $1`,
    [
      userId,
      fields.stripeCustomerId ?? null,
      fields.stripeSubscriptionId ?? null,
      fields.subscriptionStatus ?? null,
      fields.currentPeriodEnd ?? null,
    ],
  );
}

/** Reverse-lookup a user from their Stripe customer id (used by webhooks). */
export async function getUserIdByStripeCustomer(
  customerId: string,
): Promise<string | null> {
  const result = await pool.query<{ user_id: string }>(
    `SELECT user_id FROM user_billing WHERE stripe_customer_id = $1`,
    [customerId],
  );
  return result.rows[0]?.user_id ?? null;
}

/** Flag (or unflag) a user as billing-exempt. */
export async function setBillingExempt(
  userId: string,
  exempt: boolean,
): Promise<void> {
  await pool.query(
    `UPDATE user_billing SET billing_exempt = $2, updated_at = now()
     WHERE user_id = $1`,
    [userId, exempt],
  );
}

/** Return a stable App Store appAccountToken for StoreKit purchase attribution. */
export async function ensureAppleAppAccountToken(userId: string): Promise<string> {
  const billing = await ensureBilling(userId);
  if (billing.appleAppAccountToken) {
    return billing.appleAppAccountToken;
  }

  const token = randomUUID();
  const result = await pool.query<{ apple_app_account_token: string }>(
    `UPDATE user_billing
     SET apple_app_account_token = COALESCE(apple_app_account_token, $2),
         updated_at = now()
     WHERE user_id = $1
     RETURNING apple_app_account_token`,
    [userId, token],
  );
  const row = result.rows[0];
  if (!row?.apple_app_account_token) {
    throw new Error(`Failed to create Apple app account token for ${userId}`);
  }
  return row.apple_app_account_token;
}
