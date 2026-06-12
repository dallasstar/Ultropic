-- 022_race_ambition.sql
-- Athlete's goal-race ambition: do they want to simply finish, finish strong,
-- or chase a personal best? This drives the deterministic weekly-volume ramp
-- (Science of Ultra ep.140 thresholds × Koop periodization) — "finish" targets
-- the to-finish weekly volume, "finish_strong" the perform-well threshold, and
-- "personal_best" sits above it. NULL until set (treated as finish_strong).
ALTER TABLE training_configurations
  ADD COLUMN IF NOT EXISTS race_ambition TEXT
    CHECK (race_ambition IN ('finish', 'finish_strong', 'personal_best'));
