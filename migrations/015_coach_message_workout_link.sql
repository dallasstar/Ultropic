-- Link coach chat messages to a specific workout, so post-run feedback and any
-- follow-up Q&A live in the single coach thread, addressable per run.
-- ON DELETE SET NULL (not CASCADE): plan regeneration deletes/recreates workout
-- rows; chat history must survive and simply lose the back-link.
-- Idempotent: re-applied on every deploy.
ALTER TABLE coach_messages
  ADD COLUMN IF NOT EXISTS workout_id TEXT
  REFERENCES training_plan_workouts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS coach_messages_workout_idx
  ON coach_messages (workout_id);
