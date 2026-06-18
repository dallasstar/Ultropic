-- 037_remove_generated_nonrun_sessions.sql
-- Retire generated strength / mobility / cross-training calendar sessions.
-- The include_strength column remains for migration compatibility, but the app
-- no longer reads it and the default is now off.

ALTER TABLE training_configurations
  ALTER COLUMN include_strength SET DEFAULT false;

UPDATE training_configurations
SET include_strength = false,
    updated_at = NOW()
WHERE include_strength IS DISTINCT FROM false;

COMMENT ON COLUMN training_configurations.include_strength IS
  'Deprecated. Ultropic no longer generates strength, mobility, or cross-training calendar sessions.';

UPDATE training_plan_workouts
SET workout_type = 'rest',
    description = 'Rest day.',
    planned_distance_km = 0,
    planned_duration_min = NULL,
    target_pace_min_s_per_km = NULL,
    target_pace_max_s_per_km = NULL,
    target_hr_zone = NULL,
    target_elevation_gain_m = NULL,
    structure = '[]'::jsonb,
    coach_rationale = NULL,
    updated_at = NOW()
WHERE workout_type IN ('strength', 'mobility', 'cross')
  AND workout_date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date;
