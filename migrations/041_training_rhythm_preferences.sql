-- Runner scheduling preferences for deterministic weekly rhythm.
-- Nullable for existing users; the planner falls back to weekend/available-day
-- inference when unset.

ALTER TABLE onboarding_inputs
  ADD COLUMN IF NOT EXISTS preferred_long_run_day TEXT
    CHECK (preferred_long_run_day IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'));

ALTER TABLE training_configurations
  ADD COLUMN IF NOT EXISTS preferred_long_run_day TEXT
    CHECK (preferred_long_run_day IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'));
