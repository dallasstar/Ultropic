-- Onboarding: gate new users through a guided setup flow.
-- Idempotent (re-applied each deploy).

ALTER TABLE user_profiles
  ADD COLUMN IF NOT EXISTS onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE;

-- One-time-style backfill: anyone who has already linked Intervals.icu or has
-- a training plan is clearly past onboarding. Safe to re-run (only flips
-- false -> true for established users; never re-onboards completed users).
UPDATE user_profiles
SET onboarding_completed = TRUE
WHERE onboarding_completed = FALSE
  AND user_id IN (
    SELECT user_id FROM intervals_connections
    UNION
    SELECT user_id FROM training_plans
  );
