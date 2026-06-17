-- 033_coach_cadence.sql
-- Phase 6 (default-silent, relevance-gated feedback + weekly check-in).
-- Additive + idempotent (mirrors 032 style, no CHECK — code-side clamps own
-- validation, so the columns stay free-text and forward-compatible).
--
-- feedback_considered_at is the SILENCE MARKER / re-eval key: a completed run is
-- judged for feedback exactly once. The feedback select uses the COMPOUND
-- predicate (coach_feedback IS NULL AND feedback_considered_at IS NULL), so:
--   - a run we stayed silent on stamps feedback_considered_at (coach_feedback
--     stays NULL → renders no note) and is never re-judged (no repeated
--     loadSessionActual / gate / OpenAI spend on every page load);
--   - legacy already-commented rows (coach_feedback NOT NULL) stay excluded by
--     the existing coach_feedback IS NULL clause → NO backfill needed.

ALTER TABLE training_configurations
  ADD COLUMN IF NOT EXISTS coach_feedback_frequency text NOT NULL DEFAULT 'balanced';

ALTER TABLE training_configurations
  ADD COLUMN IF NOT EXISTS check_in_frequency text NOT NULL DEFAULT 'weekly';

ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS feedback_considered_at timestamptz;
