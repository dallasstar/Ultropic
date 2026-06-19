-- Deterministic multi-week coaching phases and runner-facing strategy summary.
-- Existing plans remain valid; future regenerations populate these nullable fields.

ALTER TABLE training_plans
  ADD COLUMN IF NOT EXISTS phase_strategy_version TEXT,
  ADD COLUMN IF NOT EXISTS phase_strategy_summary TEXT,
  ADD COLUMN IF NOT EXISTS phase_strategy_audit JSONB;

ALTER TABLE training_plan_weeks
  ADD COLUMN IF NOT EXISTS training_phase_key TEXT,
  ADD COLUMN IF NOT EXISTS training_phase_title TEXT,
  ADD COLUMN IF NOT EXISTS training_phase_goal TEXT,
  ADD COLUMN IF NOT EXISTS training_phase_week INTEGER,
  ADD COLUMN IF NOT EXISTS training_phase_weeks INTEGER;
