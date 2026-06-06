-- 016_activity_intervals.sql
-- Store a compact, parsed per-rep / HR-zone summary of each activity's interval
-- breakdown (fetched from GET /activity/{id}?intervals=true). This lets the
-- coach detect a structured / quality session instead of averaging an interval
-- workout down to "aerobic". NULL = not yet fetched (the activity LIST sync only
-- stores aggregates; the per-activity detail is fetched lazily at feedback time).
ALTER TABLE intervals_activities
  ADD COLUMN IF NOT EXISTS intervals JSONB;
