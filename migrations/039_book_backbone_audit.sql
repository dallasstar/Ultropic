-- Audit the deterministic volume backbone selected for each generated plan.
-- Existing plans remain untouched; future generations write these fields.

ALTER TABLE training_plans
  ADD COLUMN IF NOT EXISTS methodology_key TEXT,
  ADD COLUMN IF NOT EXISTS book_schedule_key TEXT,
  ADD COLUMN IF NOT EXISTS volume_rule_version TEXT;
