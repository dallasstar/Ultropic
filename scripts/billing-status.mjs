// Ops diagnostic: print (and optionally reset) a user's billing row.
// Run as a Render one-off job (inside Render's network, past the DB allowlist):
//   node scripts/billing-status.mjs <email> [reset]
// "reset" clears subscription fields back to a clean trial-only state.

import pg from "pg";

const email = process.argv[2];
const mode = process.argv[3];

if (!email) {
  console.error("usage: node scripts/billing-status.mjs <email> [reset]");
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl:
    process.env.NODE_ENV === "production"
      ? { rejectUnauthorized: false }
      : undefined,
});

const userRes = await pool.query(
  'SELECT id FROM "user" WHERE lower(email) = lower($1)',
  [email],
);
const userId = userRes.rows[0]?.id;
if (!userId) {
  console.error(`No user found for ${email}`);
  await pool.end();
  process.exit(1);
}

if (mode === "reset") {
  await pool.query(
    `UPDATE user_billing
     SET subscription_status = 'none', stripe_subscription_id = NULL,
         stripe_customer_id = NULL, current_period_end = NULL, updated_at = now()
     WHERE user_id = $1`,
    [userId],
  );
  console.log(`[billing-status] reset all Stripe fields for ${email}`);
}

const row = await pool.query(
  `SELECT user_id, subscription_status, stripe_customer_id,
          stripe_subscription_id, trial_ends_at, current_period_end,
          billing_exempt
   FROM user_billing WHERE user_id = $1`,
  [userId],
);
console.log(`[billing-status] ${email}:`);
console.log(JSON.stringify(row.rows[0] ?? null, null, 2));

await pool.end();
