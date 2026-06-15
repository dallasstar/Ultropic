import { pool } from "@/lib/db";

/**
 * Wipe a user's training data so they can start over from zero, WITHOUT deleting
 * their account. Removes plans (+ cascaded weeks/workouts), the onboarding
 * survey, training config, synced activities/wellness, the Intervals connection,
 * and coach history; then flips onboarding back to "not done" so the survey
 * nudge returns. Keeps the user, their profile (name/postal/timezone), and their
 * billing/trial state intact. Runs in one transaction.
 */
export async function resetAccount(userId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Coach messages first (their workout_id FK is SET NULL, but drop them
    // wholesale), then plans (cascades weeks + workouts) before activities so the
    // workout→activity FK is gone first.
    await client.query(`DELETE FROM coach_messages WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM training_plans WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM intervals_activities WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM intervals_wellness WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM intervals_connections WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM onboarding_inputs WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM training_configurations WHERE user_id = $1`, [userId]);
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
