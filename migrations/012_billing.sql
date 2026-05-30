-- Billing & subscription entitlements (Phase 1: foundation, no paywall yet).
-- Reverse-trial model: no card up front; 14-day free trial tracked here, then
-- SGD 10/month. Certain users (owner, comped) are billing-exempt and never owe.
-- Idempotent (re-applied each deploy).

CREATE TABLE IF NOT EXISTS user_billing (
  user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  -- Stripe subscription lifecycle only: none | active | past_due | canceled.
  -- Trial state is derived separately from trial_ends_at (not stored here).
  subscription_status TEXT NOT NULL DEFAULT 'none',
  trial_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  trial_ends_at TIMESTAMPTZ,
  current_period_end TIMESTAMPTZ,
  billing_exempt BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS user_billing_customer_idx
  ON user_billing (stripe_customer_id);
CREATE INDEX IF NOT EXISTS user_billing_subscription_idx
  ON user_billing (stripe_subscription_id);

-- Owner / comped accounts never owe a subscription. Safe to re-run.
INSERT INTO user_billing (user_id, billing_exempt, subscription_status)
SELECT id, TRUE, 'none'
FROM "user"
WHERE lower(email) = 'shoaib@shoaib.me'
ON CONFLICT (user_id) DO UPDATE
  SET billing_exempt = TRUE, updated_at = now();
