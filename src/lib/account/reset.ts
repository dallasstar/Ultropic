import { pool } from "@/lib/db";
import { cleanupFuturePublishedWorkouts } from "@/lib/training-plans/calendar-sync";

/**
 * Wipe a user's training data so they can start over from zero, WITHOUT deleting
 * their account. Removes plans (+ cascaded weeks/workouts), the onboarding
 * survey, training config, the race calendar, synced activities/wellness, the
 * Intervals connection, and the coach's ENTIRE history AND memory — chat,
 * actions, parsed daily state, durable facts, and injury/no-run windows — then
 * flips onboarding back to "not done" so the survey nudge returns. Keeps the
 * user, their profile (name/postal/timezone), and their billing/trial state
 * intact. Runs in one transaction.
 *
 * Must clear EVERY per-user table except "user", user_profiles, and user_billing
 * — otherwise a "fresh start" leaks: e.g. the coach kept remembering the plan a
 * runner described before resetting (athlete_memory survived the wipe).
 */
export async function resetAccount(userId: string): Promise<void> {
  await cleanupFuturePublishedWorkouts(userId, { strict: true });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Coach state: messages, the action audit, parsed subjective state, and the
    // durable memory/facts the coach reasons from. (action_id on a message is an
    // unconstrained column, so no ordering needed.)
    await client.query(`DELETE FROM coach_messages WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM coach_actions WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM athlete_daily_state WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM athlete_memory WHERE user_id = $1`, [userId]);
    // Plans (cascades weeks + workouts) before activities so the workout→activity
    // FK is gone first.
    await client.query(`DELETE FROM training_plans WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM intervals_activities WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM intervals_wellness WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM intervals_connections WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM onboarding_inputs WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM no_run_windows WHERE user_id = $1`, [userId]);
    // Config before races (anchor_race_id → races is ON DELETE SET NULL, so order
    // is safe either way, but this keeps the intent clear).
    await client.query(`DELETE FROM training_configurations WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM races WHERE user_id = $1`, [userId]);
    await client.query(
      `UPDATE user_profiles
       SET onboarding_completed = false, updated_at = NOW()
       WHERE user_id = $1`,
      [userId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
