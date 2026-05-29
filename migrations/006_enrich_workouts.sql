-- Phase 2: enrich planned workouts with structured coaching fields and link
-- them to completed Intervals.icu activities. Idempotent (re-applied each
-- deploy): every column add is guarded with IF NOT EXISTS, which also guards
-- the inline constraints.

ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS workout_type TEXT;

ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS planned_distance_km NUMERIC;

ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS planned_duration_min INTEGER;

ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS target_pace_min_s_per_km INTEGER;

ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS target_pace_max_s_per_km INTEGER;

ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS target_hr_zone INTEGER;

ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS structure JSONB;

ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS coach_rationale TEXT;

ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'planned'
  CHECK (status IN ('planned', 'completed', 'missed', 'skipped'));

ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS completed_activity_id TEXT
  REFERENCES intervals_activities(id) ON DELETE SET NULL;

ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS coach_feedback TEXT;

CREATE INDEX IF NOT EXISTS training_plan_workouts_status_idx
  ON training_plan_workouts (user_id, status);
