-- Multi-week periodization (Phase A): store the full weekly skeleton, while
-- detailed daily workouts are generated/published only for a rolling window.
-- Idempotent (re-applied each deploy).

ALTER TABLE training_plans
  ADD COLUMN IF NOT EXISTS plan_start_date DATE;

ALTER TABLE training_plans
  ADD COLUMN IF NOT EXISTS total_weeks INTEGER;

-- Last date pushed to the Intervals.icu calendar (the rolling publish window).
ALTER TABLE training_plans
  ADD COLUMN IF NOT EXISTS published_through DATE;

CREATE TABLE IF NOT EXISTS training_plan_weeks (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES training_plans(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  week_number INTEGER NOT NULL,
  start_date DATE NOT NULL,
  phase TEXT,
  target_km NUMERIC,
  long_run_km NUMERIC,
  focus TEXT,
  coach_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (plan_id, week_number)
);

CREATE INDEX IF NOT EXISTS training_plan_weeks_user_idx
  ON training_plan_weeks (user_id, start_date);

-- Detailed workouts now belong to a macro week and track publish state.
ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS week_number INTEGER;

ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS published BOOLEAN NOT NULL DEFAULT FALSE;
