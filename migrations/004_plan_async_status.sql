-- Phase 0: make training plan generation asynchronous.
-- The migration runner re-applies every file on each deploy, so this must be
-- safe to run repeatedly.

-- Widen the status check to cover the async lifecycle:
--   queued -> generating -> pushed
--   generating -> generation_failed (OpenAI/parse error)
--   generating -> push_failed (Intervals push error; plan still saved)
-- 'generated' is kept for backward compatibility with existing rows.
ALTER TABLE training_plans
  DROP CONSTRAINT IF EXISTS training_plans_status_check;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'training_plans_status_check'
  ) THEN
    ALTER TABLE training_plans
      ADD CONSTRAINT training_plans_status_check
      CHECK (status IN (
        'queued',
        'generating',
        'generated',
        'pushed',
        'generation_failed',
        'push_failed'
      ));
  END IF;
END $$;

ALTER TABLE training_plans
  ADD COLUMN IF NOT EXISTS generation_error TEXT;

-- When the current generation job was requested. Used to detect jobs that
-- stalled (e.g. process restart mid-generation) so the UI can offer a retry.
ALTER TABLE training_plans
  ADD COLUMN IF NOT EXISTS requested_at TIMESTAMPTZ;
