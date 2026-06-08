-- 017_activity_decoupling.sql
-- Aerobic decoupling (Pa:HR drift, %) for a run — a durability / fatigue /
-- fuelling marker independent of absolute HR. Populated from the activity LIST
-- sync when present, and backfilled from the per-activity detail fetch. A column
-- (not just the intervals JSONB) so Progress can trend it across all activities.
ALTER TABLE intervals_activities
  ADD COLUMN IF NOT EXISTS decoupling NUMERIC;
