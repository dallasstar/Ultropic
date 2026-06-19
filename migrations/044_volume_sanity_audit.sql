-- Preserve high-volume self-reports separately from the capped planning input,
-- so runners are warned instead of being silently surprised later.

ALTER TABLE onboarding_inputs
  ADD COLUMN IF NOT EXISTS weekly_volume_raw_km NUMERIC,
  ADD COLUMN IF NOT EXISTS weekly_volume_sanity_status TEXT,
  ADD COLUMN IF NOT EXISTS weekly_volume_sanity_audit JSONB;

ALTER TABLE training_configurations
  ADD COLUMN IF NOT EXISTS weekly_volume_raw_km NUMERIC,
  ADD COLUMN IF NOT EXISTS weekly_volume_sanity_status TEXT,
  ADD COLUMN IF NOT EXISTS weekly_volume_sanity_audit JSONB;

ALTER TABLE training_plans
  ADD COLUMN IF NOT EXISTS volume_sanity_audit JSONB;
