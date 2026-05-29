-- Phase 1: ingest Intervals.icu training history so the coach can read what
-- the athlete actually did. Idempotent: the runner re-applies every deploy.

CREATE TABLE IF NOT EXISTS intervals_activities (
  id TEXT PRIMARY KEY, -- Intervals.icu activity id
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  athlete_id TEXT,
  start_date DATE NOT NULL,
  type TEXT,
  name TEXT,
  distance_m NUMERIC,
  moving_time_s INTEGER,
  total_elevation_gain_m NUMERIC,
  average_heartrate INTEGER,
  max_heartrate INTEGER,
  average_pace_s_per_km NUMERIC,
  icu_training_load INTEGER,
  raw JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS intervals_activities_user_date_idx
  ON intervals_activities (user_id, start_date DESC);

CREATE TABLE IF NOT EXISTS intervals_wellness (
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  ctl NUMERIC,
  atl NUMERIC,
  form NUMERIC,
  resting_hr INTEGER,
  hrv NUMERIC,
  sleep_secs INTEGER,
  raw JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, date)
);

-- Track sync freshness/errors per linked account.
ALTER TABLE intervals_connections
  ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ;

ALTER TABLE intervals_connections
  ADD COLUMN IF NOT EXISTS last_sync_error TEXT;
