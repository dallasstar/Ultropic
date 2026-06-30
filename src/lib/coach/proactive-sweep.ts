// The hourly proactive sweep (run by a Render cron). Reaches dormant runners the
// page-load after() chain never wakes: for every eligible user it runs ONLY the
// cheap, DB-gated proactivity (flexible/deload offers + the weekly check-in) —
// never the heavy on-load work (Intervals sync, activity match, LLM feedback),
// which stays on page load — then email-notifies any unseen coach message.
//
// Each proactivity fn self-locks (withUserLock blocking:false) and same-day
// gates, so the sweep and a concurrent page load can't double-post. notify's
// daily-cap claim is atomic, so overlapping runs can't double-send.

import { notifyUndeliveredByEmail } from "@/lib/coach/notify";
import { maybeOfferDeload } from "@/lib/coach/deload-offer";
import { maybeOfferFlexibleMode } from "@/lib/coach/flexible-offer";
import { maybeOfferReturnToRun } from "@/lib/coach/return-to-run-offer";
import { maybePostWeeklyCheckIn } from "@/lib/coach/weekly-checkin";
import { getAppleAccess } from "@/lib/billing/apple";
import { entitlementFromRow } from "@/lib/billing/entitlement";
import type { BillingRow, SubscriptionStatus } from "@/lib/billing/store";
import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { pool } from "@/lib/db";

const PAGE_SIZE = 200; // users per DB page
// Users processed at once (no p-limit dep). Kept at 3 so the worst case — every
// user mid-offer holding a lock client (1) + a transient gate query (1) — peaks
// at ~6 of the pool's 10 connections, leaving comfortable headroom.
const CONCURRENCY = 3;
const BUDGET_MS = 50 * 60_000; // wall-clock safety valve (hourly cadence)

type CandidateRow = {
  user_id: string;
  email: string | null;
  name: string | null;
  coach_email_paused: boolean;
  subscription_status: string;
  trial_started_at: Date | string | null;
  trial_ends_at: Date | string | null;
  current_period_end: Date | string | null;
  billing_exempt: boolean;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  apple_app_account_token: string | null;
};

export type SweepResult = {
  scanned: number;
  eligible: number;
  posted: number;
  emailed: number;
  pages: number;
  budgetHit: boolean;
};

function toIso(v: Date | string | null): string | null {
  if (v === null) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

// Reuse entitlement.ts as the single source of truth for "has access" rather
// than re-encoding the trial/subscription rules in SQL (they drift otherwise).
async function hasAccess(row: CandidateRow): Promise<boolean> {
  const billing: BillingRow = {
    userId: row.user_id,
    stripeCustomerId: row.stripe_customer_id,
    stripeSubscriptionId: row.stripe_subscription_id,
    subscriptionStatus: row.subscription_status as SubscriptionStatus,
    trialStartedAt: toIso(row.trial_started_at),
    trialEndsAt: toIso(row.trial_ends_at),
    currentPeriodEnd: toIso(row.current_period_end),
    billingExempt: row.billing_exempt,
    appleAppAccountToken: row.apple_app_account_token,
  };
  return entitlementFromRow(billing, await getAppleAccess(row.user_id)).hasAccess;
}

async function fetchPage(limit: number, offset: number): Promise<CandidateRow[]> {
  // Onboarded users with a coaching config + an email. Dormant users are NOT
  // excluded — they are exactly who the sweep exists to reach.
  const r = await pool.query<CandidateRow>(
    `SELECT u.id AS user_id, u.email, u.name,
            tc.coach_email_paused,
            b.subscription_status, b.trial_started_at, b.trial_ends_at,
            b.current_period_end, b.billing_exempt,
            b.stripe_customer_id, b.stripe_subscription_id,
            b.apple_app_account_token
     FROM "user" u
     JOIN user_profiles up ON up.user_id = u.id AND up.onboarding_completed = TRUE
     JOIN training_configurations tc ON tc.user_id = u.id
     JOIN user_billing b ON b.user_id = u.id
     WHERE u.email IS NOT NULL
     ORDER BY u.id
     LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
  return r.rows;
}

async function processUser(
  row: CandidateRow,
): Promise<{ eligible: boolean; posted: boolean; emailed: boolean }> {
  try {
    if (!(await hasAccess(row))) {
      return { eligible: false, posted: false, emailed: false };
    }
    const userId = row.user_id;

    // Cheap, DB-gated proactivity, in the same order as the page-load chain. Each
    // short-circuits if another already spoke today, so at most one posts.
    let posted = false;
    posted = (await maybeOfferFlexibleMode(userId)) || posted;
    posted = (await maybeOfferDeload(userId)) || posted;
    posted = (await maybeOfferReturnToRun(userId)) || posted;
    posted = (await maybePostWeeklyCheckIn(userId)) || posted;

    // Notify by email if there's an unseen coach message (active users' messages
    // are already marked seen on page load, so they're skipped here).
    const tz = await getUserTimezone(userId);
    const emailed = await notifyUndeliveredByEmail({
      userId,
      email: row.email,
      name: row.name,
      tz,
      coachEmailPaused: row.coach_email_paused,
    });

    return { eligible: true, posted, emailed };
  } catch {
    // One bad user must never abort the sweep.
    return { eligible: false, posted: false, emailed: false };
  }
}

export async function runProactiveSweep(): Promise<SweepResult> {
  const startedAt = Date.now();
  const out: SweepResult = {
    scanned: 0,
    eligible: 0,
    posted: 0,
    emailed: 0,
    pages: 0,
    budgetHit: false,
  };

  let offset = 0;
  for (;;) {
    if (Date.now() - startedAt > BUDGET_MS) {
      out.budgetHit = true;
      break;
    }
    const rows = await fetchPage(PAGE_SIZE, offset);
    if (rows.length === 0) break;
    out.pages += 1;

    for (let i = 0; i < rows.length; i += CONCURRENCY) {
      if (Date.now() - startedAt > BUDGET_MS) {
        out.budgetHit = true;
        break;
      }
      const chunk = rows.slice(i, i + CONCURRENCY);
      const results = await Promise.all(chunk.map(processUser));
      for (const r of results) {
        out.scanned += 1;
        if (r.eligible) out.eligible += 1;
        if (r.posted) out.posted += 1;
        if (r.emailed) out.emailed += 1;
      }
    }

    if (out.budgetHit || rows.length < PAGE_SIZE) break;
    offset += rows.length;
  }

  return out;
}
