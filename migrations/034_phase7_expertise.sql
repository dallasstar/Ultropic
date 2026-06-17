-- 034_phase7_expertise.sql
-- Phase 7 (course simulation + in-run fuelling + state-driven deload).
-- Additive + idempotent. NO new columns and NO CHECK constraints — every input
-- already exists:
--   * course simulation reads TrainingConfiguration race scalars + the vert
--     ramp's already-stored training_plan_weeks.target_elevation_gain_m;
--   * fuelling reads athlete_daily_state.fueling (free-text JSONB, unchanged) +
--     the athlete_memory 'gut_tolerance_carbs_per_hour' convention key;
--   * deload reuses coach_actions (tool='offer_deload') + athlete_daily_state.
-- The EaseMode 'deload' is a code-level union, not a DB enum.
--
-- This index backs the per-tool cooldown lookups (offer_deload, offer_flexible,
-- weekly_checkin) that run in the layout's background after() chain on every load.

CREATE INDEX IF NOT EXISTS idx_coach_actions_user_tool_created
  ON coach_actions (user_id, tool, created_at DESC);
