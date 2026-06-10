-- 020_activity_pk_per_user.sql
-- intervals_activities PK becomes (user_id, id).
--
-- The Intervals.icu activity id alone was the PK, so if two Ultropic users ever
-- link the SAME Intervals account (household, coach/athlete sharing, duplicate
-- signup) the second user's sync upserts rows owned by the first — ON CONFLICT
-- (id) DO UPDATE never changes user_id — and the second user silently sees no
-- data. Per-user scoping makes both rows coexist.
--
-- Steps (idempotent: skipped entirely once the PK is already composite):
--   1. Drop the training_plan_workouts FK that references the old PK.
--   2. Swap the PK to (user_id, id) — no row changes; the old key is a strict
--      subset so no duplicates can exist.
--   3. Re-add the FK as composite. ON DELETE SET NULL must null ONLY
--      completed_activity_id (a column list, Postgres 15+); on older servers we
--      skip the FK — every read already LEFT JOINs, and app code clears links.
--   4. Keep a plain index on id: joins/lookups by activity id alone
--      (completed_activity_id = a.id, id = ANY($1)) lose the old PK index.
DO $$
DECLARE
  pk_cols text;
BEGIN
  SELECT string_agg(a.attname, ',' ORDER BY k.ord) INTO pk_cols
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
  JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
  WHERE t.relname = 'intervals_activities' AND c.contype = 'p';

  IF pk_cols IS DISTINCT FROM 'user_id,id' THEN
    ALTER TABLE training_plan_workouts
      DROP CONSTRAINT IF EXISTS training_plan_workouts_completed_activity_id_fkey;
    ALTER TABLE intervals_activities
      DROP CONSTRAINT IF EXISTS intervals_activities_pkey;
    ALTER TABLE intervals_activities
      ADD CONSTRAINT intervals_activities_pkey PRIMARY KEY (user_id, id);

    IF current_setting('server_version_num')::int >= 150000 THEN
      EXECUTE 'ALTER TABLE training_plan_workouts
        ADD CONSTRAINT training_plan_workouts_completed_activity_fkey
        FOREIGN KEY (user_id, completed_activity_id)
        REFERENCES intervals_activities (user_id, id)
        ON DELETE SET NULL (completed_activity_id)';
    END IF;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS intervals_activities_id_idx
  ON intervals_activities (id);
