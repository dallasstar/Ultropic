-- Apple App Store IAP entitlement foundation.
-- Stripe remains the web billing source; this adds App Store subscriptions as
-- another entitlement source for the iOS app.
-- Idempotent (re-applied safely if needed).

ALTER TABLE user_billing
  ADD COLUMN IF NOT EXISTS apple_app_account_token TEXT UNIQUE;

CREATE TABLE IF NOT EXISTS apple_subscriptions (
  original_transaction_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  app_account_token TEXT,
  product_id TEXT NOT NULL,
  environment TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (status IN (
      'unknown',
      'active',
      'grace',
      'billing_retry',
      'expired',
      'revoked',
      'refunded'
    )),
  expires_at TIMESTAMPTZ,
  grace_expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  last_transaction_id TEXT,
  last_notification_type TEXT,
  last_notification_subtype TEXT,
  last_signed_transaction TEXT,
  last_signed_renewal_info TEXT,
  last_signed_payload TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS apple_subscriptions_user_idx
  ON apple_subscriptions (user_id);

CREATE INDEX IF NOT EXISTS apple_subscriptions_token_idx
  ON apple_subscriptions (app_account_token);

CREATE INDEX IF NOT EXISTS apple_subscriptions_status_idx
  ON apple_subscriptions (status, expires_at, grace_expires_at);
