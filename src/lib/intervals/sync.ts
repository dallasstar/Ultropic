import { pool } from "@/lib/db";
import { syncActivities } from "@/lib/intervals/activities";
import { getConnectionByUserId } from "@/lib/intervals/connections";
import { syncWellness } from "@/lib/intervals/wellness";

const SYNC_THROTTLE_MS = 60 * 60 * 1000; // 1 hour

export type SyncState = {
  lastSyncedAt: Date | null;
  lastSyncError: string | null;
};

export type SyncResult = {
  ok: boolean;
  skipped?: boolean;
  activities?: number;
  wellness?: number;
  error?: string;
};

export async function getSyncState(userId: string): Promise<SyncState | null> {
  const result = await pool.query<{
    last_synced_at: Date | null;
    last_sync_error: string | null;
  }>(
    `SELECT last_synced_at, last_sync_error
     FROM intervals_connections
     WHERE user_id = $1`,
    [userId],
  );

  if (!result.rowCount) {
    return null;
  }

  return {
    lastSyncedAt: result.rows[0].last_synced_at,
    lastSyncError: result.rows[0].last_sync_error,
  };
}

/**
 * Pull recent activities + wellness from Intervals.icu. Throttled to once per
 * hour by default; pass `force` to bypass the throttle, or `maxAgeMs` to use a
 * shorter freshness window (e.g. the coach chat uses ~60s so a just-uploaded
 * run shows up). Never throws: failures are recorded on the connection row and
 * returned, so callers can degrade gracefully instead of breaking.
 */
export async function syncIntervalsData(
  userId: string,
  options?: { force?: boolean; maxAgeMs?: number },
): Promise<SyncResult> {
  const connection = await getConnectionByUserId(userId);
  if (!connection) {
    return { ok: false, error: "Intervals.icu is not linked." };
  }

  if (!options?.force) {
    const throttleMs = options?.maxAgeMs ?? SYNC_THROTTLE_MS;
    // Atomically CLAIM the sync by stamping last_synced_at up front — a plain
    // read-check-then-fetch let two concurrent page loads (two tabs) both pass
    // the check and double-fetch. Whoever claims the row syncs; everyone else
    // skips. The stamp staying set on failure is intentional (see catch).
    const claimed = await pool.query(
      `UPDATE intervals_connections
       SET last_synced_at = NOW(), updated_at = NOW()
       WHERE user_id = $1
         AND (last_synced_at IS NULL
              OR last_synced_at < NOW() - ($2::int * interval '1 millisecond'))
       RETURNING user_id`,
      [userId, throttleMs],
    );
    if (claimed.rowCount === 0) {
      return { ok: true, skipped: true };
    }
  }

  try {
    const [activities, wellness] = await Promise.all([
      syncActivities(userId),
      syncWellness(userId),
    ]);

    await pool.query(
      `UPDATE intervals_connections
       SET last_synced_at = NOW(), last_sync_error = NULL, updated_at = NOW()
       WHERE user_id = $1`,
      [userId],
    );

    return { ok: true, activities, wellness };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Intervals sync failed.";
    // Stamp last_synced_at even on failure so we don't hammer the API on every
    // page load; the user can force a retry from "Sync now".
    await pool.query(
      `UPDATE intervals_connections
       SET last_synced_at = NOW(), last_sync_error = $2, updated_at = NOW()
       WHERE user_id = $1`,
      [userId, message.slice(0, 1000)],
    );

    return { ok: false, error: message };
  }
}
