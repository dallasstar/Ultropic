-- Representative single-user graph for the DB smoke test. Dates are relative to
-- CURRENT_DATE so "today/this week" paths (getTodayView, getWeekView) have rows
-- to chew on. The two same-day activities (act-1 / act-2) exist specifically to
-- exercise the session-fragment grouping query that broke in prod (the
-- ambiguous start_date). Idempotent: truncate-then-insert.

TRUNCATE training_plan_workouts, training_plan_weeks, training_plans,
         intervals_activities, intervals_wellness, intervals_connections,
         coach_messages, user_billing, onboarding_inputs,
         training_configurations, user_profiles RESTART IDENTITY CASCADE;
-- Tombstones are NOT FK'd to "user" (they outlive the cascade), so clear them
-- explicitly for deterministic reruns.
TRUNCATE deletion_tombstones;
DELETE FROM "user" WHERE id = 'test-user';

INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
VALUES ('test-user', 'Test Runner', 'test@example.com', true, NOW(), NOW());

INSERT INTO user_profiles
  (user_id, name, email, postal_code, latitude, longitude, timezone, onboarding_completed)
VALUES
  ('test-user', 'Test Runner', 'test@example.com', '238801', 1.3048, 103.8318,
   'Asia/Singapore', true);

INSERT INTO training_configurations
  (user_id, goals_description, target_distance, target_distance_unit,
   target_elevation_gain, target_elevation_unit, target_race_time_minutes,
   target_surface, race_ambition, race_date,
   goal_type, priority_race_distance_km, available_days,
   reported_weekly_volume_km, reported_weekly_volume_km_source,
   reported_weekly_volume_km_captured_at)
VALUES
  ('test-user', 'Finish my first 55k trail ultra', 55, 'km',
   2500, 'm', 480, 'runnable_trail', 'finish_strong', CURRENT_DATE + 120,
   'race', 55, ARRAY['Mon','Wed','Fri','Sun'],
   30, 'self_reported', NOW() - INTERVAL '10 days');

-- Survey capture (migration 023). Self-reported 10 days ago — old enough that
-- reconciliation would prefer device data IF >=3 device-weeks existed; the seed
-- has only 3 recent activities across distinct weeks, so this exercises the rule.
INSERT INTO onboarding_inputs
  (user_id, goal_type, priority_race_distance_km, ambition, available_days,
   weekly_volume_km, weekly_volume_km_source, weekly_volume_km_captured_at,
   zone2_pace_s_per_km, zone2_pace_source, zone2_pace_captured_at,
   upcoming_race_distance_km, upcoming_race_surface, upcoming_race_date)
VALUES
  ('test-user', 'race', 55, 'finish_strong', ARRAY['Mon','Wed','Fri','Sun'],
   30, 'self_reported', NOW() - INTERVAL '10 days',
   375, 'self_reported', NOW() - INTERVAL '10 days',
   55, 'runnable_trail', CURRENT_DATE + 120);

INSERT INTO training_plans
  (id, user_id, status, plan_start_date, total_weeks, published_through)
VALUES
  ('plan-1', 'test-user', 'generated',
   date_trunc('week', CURRENT_DATE)::date - 7, 18,
   CURRENT_DATE + 13);

-- Three weeks: last / this / next, so a "current week" always resolves.
INSERT INTO training_plan_weeks
  (id, plan_id, user_id, week_number, start_date, phase, target_km, long_run_km,
   focus, coach_note, target_elevation_gain_m)
VALUES
  ('wk-1', 'plan-1', 'test-user', 1, date_trunc('week', CURRENT_DATE)::date - 7,
   'base', 42, 18, 'Aerobic base', 'Keep it easy.', 600),
  ('wk-2', 'plan-1', 'test-user', 2, date_trunc('week', CURRENT_DATE)::date,
   'build', 50, 22, 'Build week', 'Climbing in the long run.', 800),
  ('wk-3', 'plan-1', 'test-user', 3, date_trunc('week', CURRENT_DATE)::date + 7,
   'build', 55, 24, 'Build week', 'Hold the load.', 900);

-- act-1 + act-2 share a date: a stop/restart that must merge into one session.
-- act-3/4/5 give the 28-day history aggregates something to sum. Inserted before
-- the workouts, which FK their completed_activity_id back to these rows.
INSERT INTO intervals_activities
  (id, user_id, athlete_id, start_date, start_time, type, name,
   distance_m, moving_time_s, elapsed_time_s, total_elevation_gain_m,
   average_heartrate, max_heartrate, average_pace_s_per_km, source)
VALUES
  ('act-1', 'test-user', 'ath-1', CURRENT_DATE, CURRENT_DATE + TIME '07:00',
   'Run', 'Morning Run', 6500, 2100, 2150, 90, 142, 165, 323, 'intervals'),
  ('act-2', 'test-user', 'ath-1', CURRENT_DATE, CURRENT_DATE + TIME '07:40',
   'Run', 'Morning Run (cont.)', 1500, 520, 540, 20, 145, 160, 347, 'intervals'),
  ('act-3', 'test-user', 'ath-1', CURRENT_DATE - 3, CURRENT_DATE - 3 + TIME '06:30',
   'Run', 'Steady', 12000, 3900, 3950, 180, 150, 172, 325, 'intervals'),
  ('act-4', 'test-user', 'ath-1', CURRENT_DATE - 10, CURRENT_DATE - 10 + TIME '06:30',
   'Run', 'Easy', 10000, 3300, 3350, 140, 140, 158, 330, 'intervals'),
  ('act-5', 'test-user', 'ath-1', CURRENT_DATE - 20, CURRENT_DATE - 20 + TIME '06:30',
   'Run', 'Long', 18000, 6300, 6400, 350, 148, 168, 350, 'intervals');

-- Today's session is completed and linked to act-1 → exercises the today
-- run-detail path (buildRunDetail → loadSessionActual → fragment grouping).
INSERT INTO training_plan_workouts
  (id, plan_id, user_id, workout_date, description, intervals_external_id,
   workout_type, planned_distance_km, planned_duration_min,
   target_elevation_gain_m, structure, status, completed_activity_id, week_number)
VALUES
  ('wo-today', 'plan-1', 'test-user', CURRENT_DATE,
   '8 km easy on soft trail', 'ext-today', 'easy', 8, 50, 120,
   '[]'::jsonb, 'completed', 'act-1', 2),
  ('wo-future', 'plan-1', 'test-user', CURRENT_DATE + 2,
   '22 km long run with climbing', 'ext-future', 'long', 22, 150, 600,
   '[]'::jsonb, 'planned', NULL, 2),
  ('wo-past', 'plan-1', 'test-user', CURRENT_DATE - 3,
   '12 km steady', 'ext-past', 'easy', 12, 75, 200,
   '[]'::jsonb, 'completed', 'act-3', 1);

INSERT INTO intervals_wellness
  (user_id, date, ctl, atl, form, resting_hr, hrv)
VALUES
  ('test-user', CURRENT_DATE, 42, 38, 4, 47, 65);

-- The remaining user-data tables, so the account-deletion cascade test proves
-- EVERY table is wiped (not just the read-path ones above).
INSERT INTO intervals_connections
  (user_id, athlete_id, access_token, refresh_token, expires_at)
VALUES
  ('test-user', 'ath-1', 'tok-access', 'tok-refresh', CURRENT_DATE + 365);

INSERT INTO coach_messages (id, user_id, role, content)
VALUES
  ('msg-1', 'test-user', 'user', 'How hilly should my long run be?'),
  ('msg-2', 'test-user', 'coach', 'Aim for around 600 m of climbing this week.');

INSERT INTO user_billing
  (user_id, stripe_customer_id, subscription_status, trial_ends_at)
VALUES
  ('test-user', 'cus_test123', 'none', CURRENT_DATE + 14);
