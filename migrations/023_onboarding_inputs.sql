-- 023_onboarding_inputs.sql
-- Immutable capture of the progressive-onboarding survey. This is the record of
-- exactly what the user entered (or had auto-read from a device) and when, with
-- a source marker per metric. The plan engine reads a FROZEN snapshot from
-- training_configurations (migration 024) rather than this table directly — this
-- is the audit/source-of-truth for "value X from source Y at time Z", which also
-- powers the self-reported-vs-device reconciliation. Columns are nullable so a
-- partially-completed survey can be saved as a draft; the API validates.
CREATE TABLE IF NOT EXISTS onboarding_inputs (
  user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  goal_type TEXT CHECK (goal_type IN ('general', 'race')),
  -- The distance the athlete specialises toward, even with no specific race.
  priority_race_distance_km NUMERIC CHECK (priority_race_distance_km > 0),
  -- Ambition for that distance — reuses the race_ambition tiers; applies to the
  -- no-race case too (drives how hard the repeating build/peak/taper cycles go).
  ambition TEXT CHECK (ambition IN ('finish', 'finish_strong', 'personal_best')),
  available_days TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],   -- e.g. ['Mon','Wed','Fri']
  -- Self-reported (or device-read) recent training, each with a captured-at
  -- timestamp + source so reconciliation can later prefer real device data.
  weekly_volume_km NUMERIC CHECK (weekly_volume_km >= 0),
  weekly_volume_km_captured_at TIMESTAMPTZ,
  weekly_volume_km_source TEXT CHECK (weekly_volume_km_source IN ('self_reported', 'device')),
  zone2_pace_s_per_km INTEGER CHECK (zone2_pace_s_per_km > 0),
  zone2_pace_captured_at TIMESTAMPTZ,
  zone2_pace_source TEXT CHECK (zone2_pace_source IN ('self_reported', 'device')),
  -- Optional concrete upcoming race (only when goal_type = 'race').
  upcoming_race_distance_km NUMERIC,
  upcoming_race_elevation_gain_m NUMERIC,
  upcoming_race_surface TEXT
    CHECK (upcoming_race_surface IN ('technical_trail', 'runnable_trail', 'pavement')),
  upcoming_race_target_time_minutes INTEGER,
  upcoming_race_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
