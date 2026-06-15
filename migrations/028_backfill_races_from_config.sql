-- 028_backfill_races_from_config.sql
-- Seed the new race calendar from existing single-race data. Idempotent:
-- deterministic race_id (md5) + NOT EXISTS guards so re-running (the runner is
-- ledger-less and re-applies every file on every deploy) never duplicates. No
-- destructive operations. md5() is used ONLY here; runtime inserts use a UUID.
--
-- Lexical order is load-bearing: this depends on 026 (races) + 027 (anchor col).

-- (1) Each user with a LIVE race goal → one A-row. A past race seeds as
-- 'completed' (with completed_at) so "Past races" sorted by completed_at never
-- shows a NULL key; a future race stays 'planned'. CURRENT_DATE is the Postgres
-- server tz (UTC) here — accepted as a one-row edge for a race exactly "today";
-- the first recomputeAnchor() on app load re-evaluates "nearest planned A ≥ today"
-- in the user's own timezone and corrects any planned/completed misclassification.
-- The goal_type='race' predicate is correct vs convertRaceGoalToGeneral, which
-- nulls race_date — so converted-general users (race_date IS NULL) are excluded.
INSERT INTO races (
  race_id, user_id, race_date, priority, distance, distance_unit,
  elevation_gain, elevation_unit, target_surface, target_time_minutes,
  ambition, status, completed_at
)
SELECT
  md5(tc.user_id || '-anchor'),
  tc.user_id,
  tc.race_date,
  'A',
  tc.target_distance,
  tc.target_distance_unit,
  tc.target_elevation_gain,
  tc.target_elevation_unit,
  tc.target_surface,
  tc.target_race_time_minutes,
  tc.race_ambition,
  CASE WHEN tc.race_date < CURRENT_DATE THEN 'completed' ELSE 'planned' END,
  CASE WHEN tc.race_date < CURRENT_DATE THEN tc.race_date::timestamptz ELSE NULL END
FROM training_configurations tc
WHERE tc.race_date IS NOT NULL
  AND tc.goal_type = 'race'
  AND NOT EXISTS (SELECT 1 FROM races r WHERE r.race_id = md5(tc.user_id || '-anchor'));

-- (2) Link the anchor pointer to the freshly-seeded A-row (fills NULLs only →
-- idempotent). Matched on the (still-cached) race_date so a future re-run that
-- finds a user-edited anchor leaves it alone.
UPDATE training_configurations tc
SET anchor_race_id = md5(tc.user_id || '-anchor')
FROM races r
WHERE r.race_id = md5(tc.user_id || '-anchor')
  AND r.user_id = tc.user_id
  AND r.priority = 'A'
  AND tc.anchor_race_id IS NULL
  AND r.race_date = tc.race_date;

-- (3) Converted-general users (convertRaceGoalToGeneral nulled their race_date,
-- so step 1 skipped them) who still have an upcoming-race audit in
-- onboarding_inputs: seed that PAST race as 'completed' so race history + future
-- fitness inference have it. Distinct deterministic id; never an anchor (it's
-- past). Guard "user has no races yet" excludes current race users (already
-- seeded in step 1) and makes re-runs no-ops. upcoming_race_distance_km is km
-- and elevation is metres by definition of those columns.
INSERT INTO races (
  race_id, user_id, race_date, priority, distance, distance_unit,
  elevation_gain, elevation_unit, target_surface, target_time_minutes,
  status, completed_at
)
SELECT
  md5(oi.user_id || '-onboarding-race'),
  oi.user_id,
  oi.upcoming_race_date,
  'A',
  oi.upcoming_race_distance_km,
  'km',
  oi.upcoming_race_elevation_gain_m,
  'm',
  oi.upcoming_race_surface,
  oi.upcoming_race_target_time_minutes,
  'completed',
  oi.upcoming_race_date::timestamptz
FROM onboarding_inputs oi
WHERE oi.upcoming_race_date IS NOT NULL
  -- Only PAST onboarding races become 'completed' history. A converted-general
  -- user's race is always past (conversion happens after it passes); this guard
  -- just makes "seed as completed" provably correct.
  AND oi.upcoming_race_date < CURRENT_DATE
  AND NOT EXISTS (SELECT 1 FROM races r WHERE r.user_id = oi.user_id);
