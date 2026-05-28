CREATE TABLE IF NOT EXISTS training_plans (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  openai_response_id TEXT,
  vector_store_id TEXT,
  status TEXT NOT NULL DEFAULT 'generated' CHECK (status IN ('generated', 'pushed', 'push_failed')),
  push_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS training_plan_workouts (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES training_plans(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  workout_date DATE NOT NULL,
  description TEXT NOT NULL,
  intervals_external_id TEXT NOT NULL,
  intervals_event_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS training_plans_user_created_idx
  ON training_plans (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS training_plan_workouts_plan_date_idx
  ON training_plan_workouts (plan_id, workout_date);

CREATE INDEX IF NOT EXISTS training_plan_workouts_user_date_idx
  ON training_plan_workouts (user_id, workout_date);
