-- 018_plan_elevation_targets.sql
-- Prescribed vertical: a target elevation gain for individual workouts (long
-- runs / hill sessions) and a weekly target for the periodization, so the coach
-- can train the climbing for hilly / trail / ultra goals. NULL = no vert target
-- (flat-road plans leave these unset).
ALTER TABLE training_plan_workouts
  ADD COLUMN IF NOT EXISTS target_elevation_gain_m INTEGER;
ALTER TABLE training_plan_weeks
  ADD COLUMN IF NOT EXISTS target_elevation_gain_m INTEGER;
