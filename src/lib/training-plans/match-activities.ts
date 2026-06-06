import { pool } from "@/lib/db";

/**
 * Reconcile planned workouts against synced Intervals.icu activities so the
 * dashboard can show completed-vs-planned adherence:
 *
 * - A planned (or previously `missed`) workout on or before today that has a
 *   same-day running activity is marked `completed` and linked to that activity
 *   (the longest run that day, if there are several). Re-checking `missed` rows
 *   means a run uploaded late (after the day was marked missed) is rescued.
 * - A planned workout strictly before today with no matching activity, that
 *   isn't a rest day, is marked `missed`.
 *
 * A manual `skipped` is never overwritten. Idempotent and cheap — safe to run
 * on every dashboard load (and on coach chat) after a sync.
 */
export async function matchCompletedActivities(userId: string) {
  await pool.query(
    `UPDATE training_plan_workouts w
     SET completed_activity_id = (
           SELECT a.id FROM intervals_activities a
           WHERE a.user_id = w.user_id
             AND a.start_date = w.workout_date
             AND (a.type IS NULL OR a.type ILIKE '%run%')
           ORDER BY a.distance_m DESC NULLS LAST
           LIMIT 1
         ),
         status = 'completed',
         updated_at = NOW()
     WHERE w.user_id = $1
       AND w.status IN ('planned', 'missed')
       AND w.workout_date <= CURRENT_DATE
       AND EXISTS (
         SELECT 1 FROM intervals_activities a
         WHERE a.user_id = w.user_id
           AND a.start_date = w.workout_date
           AND (a.type IS NULL OR a.type ILIKE '%run%')
       )`,
    [userId],
  );

  await pool.query(
    `UPDATE training_plan_workouts w
     SET status = 'missed', updated_at = NOW()
     WHERE w.user_id = $1
       AND w.status = 'planned'
       AND w.workout_date < CURRENT_DATE
       AND w.completed_activity_id IS NULL
       AND COALESCE(w.workout_type, '') <> 'rest'`,
    [userId],
  );
}
