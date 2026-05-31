-- Billing P5: track which lifecycle emails have been sent per user so the
-- daily reminder sweep is idempotent (a missed/late cron run never double-sends).
-- Idempotent (re-applied each deploy).

ALTER TABLE user_billing
  ADD COLUMN IF NOT EXISTS welcome_email_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS trial_d7_email_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS trial_d2_email_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS trial_ended_email_sent_at TIMESTAMPTZ;
