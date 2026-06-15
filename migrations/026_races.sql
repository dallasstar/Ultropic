-- 026_races.sql
-- First-class race calendar: one row per event, A/B/C priority. A frequent
-- racer's season is a calendar of events, not a single anchor. This table is the
-- source of truth; training_configurations' scalar race columns become a
-- denormalized cache of the nearest future A-race (the "anchor"), written ONLY
-- via recomputeAnchor(). Column names mirror the config's scalar names INCLUDING
-- units (distance/distance_unit/elevation_gain/...) so promotion is a
-- column-for-column copy with NO unit conversion. Additive + idempotent.
--
-- A/B/C is the ONLY stored differentiator — everything downstream is a pure
-- function of `priority`, so the meaning can be redefined later with no migration.
CREATE TABLE IF NOT EXISTS races (
  race_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  name TEXT,
  race_date DATE NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('A', 'B', 'C')),
  distance NUMERIC,
  distance_unit TEXT CHECK (distance_unit IN ('km', 'mi')),
  elevation_gain NUMERIC,
  elevation_unit TEXT CHECK (elevation_unit IN ('m', 'ft')),
  target_surface TEXT CHECK (target_surface IN ('technical_trail', 'runnable_trail', 'pavement')),
  target_time_minutes INTEGER,
  ambition TEXT CHECK (ambition IN ('finish', 'finish_strong', 'personal_best')),
  notes TEXT,
  -- 'skipped' + a partial result_distance is how a DNF is recorded (no separate
  -- 'dnf' value); 'completed' carries a finish.
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'completed', 'skipped')),
  completed_at TIMESTAMPTZ,
  result_time_minutes INTEGER,
  result_distance NUMERIC,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Covers the leading user_id + the date range/sort of "upcoming/past" reads and
-- the "nearest A" anchor query (priority/status filtered in-row; row counts per
-- user are small, so a narrower composite index isn't worth it yet).
CREATE INDEX IF NOT EXISTS races_user_date_idx ON races (user_id, race_date);
CREATE INDEX IF NOT EXISTS races_user_status_idx ON races (user_id, status);
