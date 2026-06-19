-- Audit availability feasibility for generated plans.
-- Existing plans remain valid; future generations write these nullable fields.

ALTER TABLE training_plans
  ADD COLUMN IF NOT EXISTS availability_rule_version TEXT,
  ADD COLUMN IF NOT EXISTS availability_status TEXT
    CHECK (availability_status IN ('feasible', 'constrained', 'infeasible')),
  ADD COLUMN IF NOT EXISTS availability_audit JSONB;
