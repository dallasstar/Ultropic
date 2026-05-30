-- Coach memory (cheap fix): mark workouts the coach has explicitly adjusted so
-- regeneration / roll-forward preserve them instead of overwriting them.
-- Idempotent.

ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS coach_modified BOOLEAN NOT NULL DEFAULT FALSE;
