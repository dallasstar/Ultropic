import { createHmac } from "node:crypto";

import { pool } from "@/lib/db";

// Pseudonymous account tombstones for trial-abuse prevention + the privacy
// policy's 6-month retention. We never store the raw email — only a peppered
// HMAC of the NORMALISED address, so the table alone can't be used to test
// "was X a user" without the server secret, and it's purged at 6 months.

const PEPPER =
  process.env.ACCOUNT_HASH_PEPPER ??
  process.env.BETTER_AUTH_SECRET ??
  "ultropic-dev-pepper";

/**
 * Normalise so the same human can't farm trials with aliases of one inbox:
 * lowercase/trim, drop any "+suffix" (routes to the base inbox at every host),
 * and strip dots in the local part for Gmail (gmail ignores them).
 */
export function normalizeEmail(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return e;
  let local = e.slice(0, at);
  const domain = e.slice(at + 1);
  const plus = local.indexOf("+");
  if (plus >= 0) local = local.slice(0, plus);
  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.replace(/\./g, "");
  }
  return `${local}@${domain}`;
}

export function hashEmail(email: string): string {
  return createHmac("sha256", PEPPER).update(normalizeEmail(email)).digest("hex");
}

export type Tombstone = {
  lastTrialEndedAt: string | null;
  deletedAt: string;
};

/**
 * Record a deletion. Called from beforeDelete BEFORE the cascade wipes
 * user_billing, so we still have the prior trial end. Upserts by email hash so
 * a repeat deletion just refreshes the clock.
 */
export async function writeDeletionTombstone(
  email: string,
  lastTrialEndedAt: string | null,
): Promise<void> {
  await pool.query(
    `INSERT INTO deletion_tombstones (email_hash, last_trial_ended_at, deleted_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (email_hash) DO UPDATE SET
       last_trial_ended_at = EXCLUDED.last_trial_ended_at,
       deleted_at = NOW()`,
    [hashEmail(email), lastTrialEndedAt],
  );
}

/** The tombstone for this email if it was deleted within the last 6 months. */
export async function checkDeletionTombstone(
  email: string,
): Promise<Tombstone | null> {
  const res = await pool.query<{
    last_trial_ended_at: Date | null;
    deleted_at: Date;
  }>(
    `SELECT last_trial_ended_at, deleted_at
     FROM deletion_tombstones
     WHERE email_hash = $1 AND deleted_at > now() - interval '6 months'`,
    [hashEmail(email)],
  );
  if (res.rowCount === 0) return null;
  const r = res.rows[0];
  return {
    lastTrialEndedAt: r.last_trial_ended_at?.toISOString() ?? null,
    deletedAt: r.deleted_at.toISOString(),
  };
}

/** Hard-purge tombstones older than 6 months (daily). Returns rows removed. */
export async function purgeExpiredTombstones(): Promise<number> {
  const res = await pool.query(
    `DELETE FROM deletion_tombstones WHERE deleted_at <= now() - interval '6 months'`,
  );
  return res.rowCount ?? 0;
}
