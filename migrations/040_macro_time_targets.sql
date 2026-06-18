-- Time-first trail/ultra display support.
-- Existing plans remain valid; future regenerations write these nullable fields.

ALTER TABLE training_plan_weeks
  ADD COLUMN IF NOT EXISTS target_duration_min INTEGER,
  ADD COLUMN IF NOT EXISTS long_run_duration_min INTEGER;

ALTER TABLE onboarding_inputs
  ADD COLUMN IF NOT EXISTS weekly_duration_min INTEGER CHECK (weekly_duration_min >= 0),
  ADD COLUMN IF NOT EXISTS weekly_duration_captured_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS weekly_duration_source TEXT
    CHECK (weekly_duration_source IN ('self_reported', 'device'));

ALTER TABLE training_configurations
  ADD COLUMN IF NOT EXISTS reported_weekly_duration_min INTEGER,
  ADD COLUMN IF NOT EXISTS reported_weekly_duration_source TEXT
    CHECK (reported_weekly_duration_source IN ('self_reported', 'device')),
  ADD COLUMN IF NOT EXISTS reported_weekly_duration_captured_at TIMESTAMPTZ;
