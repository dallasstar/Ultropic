CREATE TABLE IF NOT EXISTS user_profiles (
  user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  name TEXT,
  email TEXT,
  postal_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS training_configurations (
  user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  goals_description TEXT,
  target_distance NUMERIC,
  target_distance_unit TEXT CHECK (target_distance_unit IN ('km', 'mi')),
  target_elevation_gain NUMERIC,
  target_elevation_unit TEXT CHECK (target_elevation_unit IN ('m', 'ft')),
  target_race_time_minutes INTEGER,
  target_surface TEXT CHECK (target_surface IN ('technical_trail', 'runnable_trail', 'pavement')),
  race_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
