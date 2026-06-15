-- 024_training_config_survey.sql
-- Extend training_configurations with the survey-derived fields the plan engine
-- reads, plus the FROZEN reported-metric snapshot it writes at plan-creation
-- time. The split is deliberate: onboarding_inputs (023) is the immutable user
-- capture; these reported_* columns are the value+source+timestamp the engine
-- actually committed to when it built the plan (one-way: written only by the
-- engine, never the settings form). All NULL-safe for existing rows.
ALTER TABLE training_configurations
  ADD COLUMN IF NOT EXISTS goal_type TEXT
    CHECK (goal_type IN ('general', 'race')),
  -- The specialisation distance for the no-race / general-improvement case.
  ADD COLUMN IF NOT EXISTS priority_race_distance_km NUMERIC,
  ADD COLUMN IF NOT EXISTS available_days TEXT[],
  -- Frozen-at-plan-creation weekly volume the ramp was built from.
  ADD COLUMN IF NOT EXISTS reported_weekly_volume_km NUMERIC,
  ADD COLUMN IF NOT EXISTS reported_weekly_volume_km_source TEXT
    CHECK (reported_weekly_volume_km_source IN ('self_reported', 'device')),
  ADD COLUMN IF NOT EXISTS reported_weekly_volume_km_captured_at TIMESTAMPTZ,
  -- Frozen-at-plan-creation Zone 2 pace (seconds/km, matching pace conventions).
  ADD COLUMN IF NOT EXISTS reported_zone2_pace_s_per_km INTEGER,
  ADD COLUMN IF NOT EXISTS reported_zone2_pace_source TEXT
    CHECK (reported_zone2_pace_source IN ('self_reported', 'device')),
  ADD COLUMN IF NOT EXISTS reported_zone2_pace_captured_at TIMESTAMPTZ;
