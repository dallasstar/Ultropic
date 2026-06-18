-- 036_device_connected.sql
-- Watch-connection UX: the Intervals API exposes no way to query whether a
-- COROS/Garmin is linked, so until now we could only infer it from arriving
-- activities — leaving a "connected but no runs yet" runner in limbo. The
-- CONNECTED_SERVICE webhook fills that gap: it fires when the athlete links a
-- device service to Intervals, independent of any upload. We stamp the time we
-- last saw that signal so getWatchStatus can show a positive "watch connected,
-- waiting for your first run" state. Additive; only covers connections made
-- after we subscribe (pre-existing ones keep the activity-inference fallback).
ALTER TABLE intervals_connections
  ADD COLUMN IF NOT EXISTS device_connected_at timestamptz;
