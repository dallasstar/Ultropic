import { pool } from "@/lib/db";

/**
 * Run `fn` while holding a Postgres session-level advisory lock keyed by user,
 * so per-user plan work (generation, roll-forward) can't run concurrently.
 *
 * - blocking: true  → waits for the lock, always runs `fn` (use for
 *   user-initiated generation that must not be skipped).
 * - blocking: false → tries the lock; if another holder has it, returns null
 *   without running `fn` (use for opportunistic background work).
 */
export async function withUserLock<T>(
  userId: string,
  options: { blocking: boolean },
  fn: () => Promise<T>,
): Promise<T | null> {
  const client = await pool.connect();
  try {
    if (options.blocking) {
      await client.query("SELECT pg_advisory_lock(hashtext($1))", [userId]);
    } else {
      const got = await client.query<{ ok: boolean }>(
        "SELECT pg_try_advisory_lock(hashtext($1)) AS ok",
        [userId],
      );
      if (!got.rows[0]?.ok) {
        return null;
      }
    }
    try {
      return await fn();
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", [userId]);
    }
  } finally {
    client.release();
  }
}
