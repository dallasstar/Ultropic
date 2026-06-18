import type { PoolClient } from "pg";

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

/**
 * Like {@link withUserLock}, but ALSO wraps `fn` in a single transaction and
 * hands it the checked-out client, so every write done through that client
 * commits all-or-nothing. The lock is taken with `pg_advisory_xact_lock` —
 * transaction-scoped, so it auto-releases on COMMIT/ROLLBACK. It shares the same
 * key space as withUserLock's session lock, so the two still mutually exclude
 * (a session-level and xact-level advisory lock on the same key conflict).
 *
 * - blocking: false → if another holder has the lock, ROLLBACK and return null
 *   without running `fn` (opportunistic background work).
 * - On any throw, the transaction is rolled back and the error re-thrown.
 *
 * NOTE on blocking:true: the lock is acquired as a single statement, so the wait
 * is bounded by the pool's statement_timeout (it does NOT wait forever). If a
 * holder keeps the key longer than that (e.g. a plan generation grinding through
 * OpenAI + Intervals I/O under the session-level withUserLock), the acquire is
 * cancelled and this throws — surfacing to the user as a retryable
 * mutation_failed rather than a hang. That degradation is intentional.
 *
 * IMPORTANT: do NOT do slow external I/O (e.g. publishing to Intervals) inside
 * `fn` — it holds BOTH the advisory lock AND a pooled connection for the whole
 * callback. Mutate here, let this return/commit, THEN do best-effort I/O.
 */
export async function withUserLockAndTransaction<T>(
  userId: string,
  options: { blocking: boolean },
  fn: (client: PoolClient) => Promise<T>,
): Promise<T | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let locked = true;
    if (options.blocking) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [userId]);
    } else {
      const got = await client.query<{ ok: boolean }>(
        "SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok",
        [userId],
      );
      locked = got.rows[0]?.ok ?? false;
    }
    if (!locked) {
      await client.query("ROLLBACK");
      return null;
    }
    try {
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    }
  } finally {
    client.release();
  }
}
