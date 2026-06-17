import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { pool } from "@/lib/db";
import { todayInTimeZone } from "@/lib/time";

/**
 * Reconcile planned workouts against synced Intervals.icu activities so the
 * dashboard can show completed-vs-planned adherence. "Today" is the athlete's
 * local calendar day (NOT the server's UTC day — UTC `CURRENT_DATE` meant a
 * Singapore morning run couldn't complete today's workout until ~8am SGT):
 *
 * - A planned (or previously `missed`) workout on or before today that has a
 *   same-day running activity is marked `completed` and linked to that activity
 *   (a real synced run is preferred over a manual log; the longest run that day
 *   if there are several). Re-checking `missed` rows means a run uploaded late
 *   (after the day was marked missed) is rescued.
 * - A planned workout strictly before today with no matching activity, that
 *   isn't a rest day, is marked `missed`.
 * - A manual log is superseded once the real device run lands for that day: the
 *   workout re-links to the synced run and the manual placeholder is removed, so
 *   it can't masquerade as a phantom second run of a double.
 *
 * A manual `skipped` is never overwritten. Idempotent and cheap — safe to run
 * on every dashboard load (and on coach chat) after a sync.
 */
export async function matchCompletedActivities(userId: string) {
  const today = todayInTimeZone(await getUserTimezone(userId));

  // Supersede a manual log with the real synced run for that day, when they're
  // clearly the same run (same date; distance within 15%, or either unknown).
  // The target is the CLOSEST-distance qualifying synced run — not simply the
  // longest of the day, which on a doubles day could re-link a manual 5k to the
  // synced 21k. Per pair, in order: copy the athlete's subjective rpe/notes
  // onto the synced run (device data wins on metrics, but the athlete's own
  // words must survive), re-point any workout, then drop the manual row. A
  // genuinely different-distance manual run is left alone (it may be a real
  // second session). Manual rows are rare, so a per-pair loop is fine.
  const pairs = await pool.query<{
    manual_id: string;
    m_rpe: number | null;
    m_notes: string | null;
    synced_id: string;
  }>(
    `SELECT m.id AS manual_id, m.rpe AS m_rpe, m.notes AS m_notes,
            s.id AS synced_id
     FROM intervals_activities m
     JOIN LATERAL (
       SELECT s.id FROM intervals_activities s
       WHERE s.user_id = m.user_id
         AND s.start_date = m.start_date
         AND s.source = 'intervals'
         AND (s.type IS NULL OR s.type ILIKE '%run%')
         AND (
           m.distance_m IS NULL OR s.distance_m IS NULL
           OR ABS(s.distance_m - m.distance_m) <= 0.15 * GREATEST(m.distance_m, 1)
         )
       ORDER BY
         CASE WHEN m.distance_m IS NULL OR s.distance_m IS NULL THEN NULL
              ELSE ABS(s.distance_m - m.distance_m) END ASC NULLS LAST,
         s.distance_m DESC NULLS LAST
       LIMIT 1
     ) s ON TRUE
     WHERE m.user_id = $1 AND m.source = 'manual'`,
    [userId],
  );

  for (const p of pairs.rows) {
    if (p.m_rpe !== null || p.m_notes !== null) {
      await pool.query(
        `UPDATE intervals_activities
         SET rpe = COALESCE(rpe, $3), notes = COALESCE(notes, $4),
             updated_at = NOW()
         WHERE id = $2 AND user_id = $1`,
        [userId, p.synced_id, p.m_rpe, p.m_notes],
      );
    }
    await pool.query(
      `UPDATE training_plan_workouts
       SET completed_activity_id = $3, updated_at = NOW()
       WHERE user_id = $1 AND completed_activity_id = $2`,
      [userId, p.manual_id, p.synced_id],
    );
    await pool.query(
      `DELETE FROM intervals_activities WHERE id = $2 AND user_id = $1`,
      [userId, p.manual_id],
    );
  }

  await pool.query(
    `UPDATE training_plan_workouts w
     SET completed_activity_id = (
           SELECT a.id FROM intervals_activities a
           WHERE a.user_id = w.user_id
             AND a.start_date = w.workout_date
             AND (a.type IS NULL OR a.type ILIKE '%run%')
           ORDER BY (a.source = 'manual'), a.distance_m DESC NULLS LAST
           LIMIT 1
         ),
         status = 'completed',
         updated_at = NOW()
     WHERE w.user_id = $1
       AND w.status IN ('planned', 'missed')
       AND w.workout_date <= $2::date
       AND EXISTS (
         SELECT 1 FROM intervals_activities a
         WHERE a.user_id = w.user_id
           AND a.start_date = w.workout_date
           AND (a.type IS NULL OR a.type ILIKE '%run%')
       )`,
    [userId, today],
  );

  await pool.query(
    `UPDATE training_plan_workouts w
     SET status = 'missed', updated_at = NOW()
     WHERE w.user_id = $1
       AND w.status = 'planned'
       AND w.workout_date < $2::date
       AND w.completed_activity_id IS NULL
       -- Only RUN days can be "missed". A non-run session (rest / strength /
       -- body-maintenance / cross) has no synced activity to match, so it must
       -- never auto-flip to missed and inflate the missed-run signals.
       AND COALESCE(w.workout_type, '') NOT IN ('rest', 'strength', 'mobility', 'cross')`,
    [userId, today],
  );
}
