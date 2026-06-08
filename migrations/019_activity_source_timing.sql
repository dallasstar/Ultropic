-- 019_activity_source_timing.sql
-- Source-agnostic activities + precise timing.
--
-- `source` distinguishes a synced Intervals.icu run ('intervals', the default
-- for every existing row) from a hand-entered one ('manual'). It is the key to
-- dedup (a real synced run supersedes a manual placeholder) and the home for
-- manual logging / future Strava / file uploads.
--
-- `start_time` (full datetime) + `elapsed_time_s` (wall-clock, incl. pauses) let
-- us compute a run's true END = start + elapsed. The gap between one run's end
-- and the next's start is what tells an accidental stop/restart (one session in
-- two files → merge) apart from a genuine double (two sessions → count both).
-- Captured now so that split-detection is unblocked later; no behaviour change
-- from these columns yet.
--
-- `rpe` (1-10 perceived effort) + `notes` are optional fields a manual log can
-- carry when there's no device data.
ALTER TABLE intervals_activities
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'intervals';
ALTER TABLE intervals_activities
  ADD COLUMN IF NOT EXISTS start_time TIMESTAMPTZ;
ALTER TABLE intervals_activities
  ADD COLUMN IF NOT EXISTS elapsed_time_s INTEGER;
ALTER TABLE intervals_activities
  ADD COLUMN IF NOT EXISTS rpe SMALLINT;
ALTER TABLE intervals_activities
  ADD COLUMN IF NOT EXISTS notes TEXT;
