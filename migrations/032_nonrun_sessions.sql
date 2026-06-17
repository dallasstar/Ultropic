-- 032_nonrun_sessions.sql
-- Phase 5 (non-running session taxonomy). Additive + idempotent.
-- include_strength gates whether the generator prescribes the weekly supplemental
-- strength + body-maintenance sessions. Default true (this athlete does them
-- weekly); existing rows backfill to true via the DEFAULT. No CHECK on
-- workout_type — code-side clamps own validation (house philosophy), so the
-- column stays free-text and new non-run types ('strength','mobility','cross')
-- already store fine.

ALTER TABLE training_configurations
  ADD COLUMN IF NOT EXISTS include_strength boolean NOT NULL DEFAULT true;
