import { pool } from "@/lib/db";
import {
  expiresAtFromToken,
  refreshAccessToken,
  type IntervalsTokenResponse,
} from "@/lib/intervals/tokens";

export type IntervalsConnection = {
  userId: string;
  athleteId: string;
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  scope: string | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  // When we last saw a CONNECTED_SERVICE webhook for this athlete — i.e. they
  // linked a watch to Intervals. null until that fires (pre-webhook connections).
  deviceConnectedAt: Date | null;
};

type ConnectionRow = {
  user_id: string;
  athlete_id: string;
  access_token: string;
  refresh_token: string;
  token_type: string;
  scope: string | null;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
  device_connected_at: Date | null;
};

const CONNECTION_COLUMNS = `user_id, athlete_id, access_token, refresh_token,
  token_type, scope, expires_at, created_at, updated_at, device_connected_at`;

function mapRow(row: ConnectionRow): IntervalsConnection {
  return {
    userId: row.user_id,
    athleteId: row.athlete_id,
    accessToken: row.access_token,
    refreshToken: row.refresh_token,
    tokenType: row.token_type,
    scope: row.scope,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deviceConnectedAt: row.device_connected_at,
  };
}

export async function getConnectionByUserId(userId: string) {
  const result = await pool.query<ConnectionRow>(
    `SELECT ${CONNECTION_COLUMNS}
     FROM intervals_connections
     WHERE user_id = $1`,
    [userId],
  );

  if (result.rowCount === 0) {
    return null;
  }

  return mapRow(result.rows[0]);
}

/**
 * Reverse lookup for inbound Intervals webhooks, which identify the runner by
 * their Intervals athlete_id. Returns every Ultropic user linked to that athlete
 * (normally one; a list keeps a shared-athlete edge case safe).
 */
export async function getUserIdsByAthleteId(athleteId: string): Promise<string[]> {
  const result = await pool.query<{ user_id: string }>(
    `SELECT user_id FROM intervals_connections WHERE athlete_id = $1`,
    [athleteId],
  );
  return result.rows.map((r) => r.user_id);
}

/** Stamp that the runner linked a watch to Intervals (CONNECTED_SERVICE webhook). */
export async function recordDeviceConnected(userId: string): Promise<void> {
  await pool.query(
    `UPDATE intervals_connections
     SET device_connected_at = NOW(), updated_at = NOW()
     WHERE user_id = $1`,
    [userId],
  );
}

export async function upsertConnection(
  userId: string,
  athleteId: string,
  tokens: IntervalsTokenResponse,
) {
  const expiresAt = expiresAtFromToken(tokens.expires_in);
  const result = await pool.query<ConnectionRow>(
    `INSERT INTO intervals_connections (
       user_id, athlete_id, access_token, refresh_token, token_type, scope, expires_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (user_id) DO UPDATE SET
       athlete_id = EXCLUDED.athlete_id,
       access_token = EXCLUDED.access_token,
       refresh_token = EXCLUDED.refresh_token,
       token_type = EXCLUDED.token_type,
       scope = EXCLUDED.scope,
       expires_at = EXCLUDED.expires_at,
       updated_at = NOW()
     RETURNING ${CONNECTION_COLUMNS}`,
    [
      userId,
      athleteId,
      tokens.access_token,
      tokens.refresh_token ?? "",
      tokens.token_type ?? "Bearer",
      tokens.scope ?? null,
      expiresAt,
    ],
  );

  return mapRow(result.rows[0]);
}

export async function deleteConnection(userId: string) {
  await pool.query(`DELETE FROM intervals_connections WHERE user_id = $1`, [
    userId,
  ]);
}

const REFRESH_BUFFER_MS = 5 * 60 * 1000;

export async function getValidAccessToken(userId: string) {
  const connection = await getConnectionByUserId(userId);
  if (!connection) {
    return null;
  }

  const expiresSoon =
    connection.expiresAt.getTime() - Date.now() <= REFRESH_BUFFER_MS;

  if (!expiresSoon) {
    return connection.accessToken;
  }

  // Intervals.icu issues long-lived access tokens and does not always return a
  // refresh token. When we have no refresh token there is nothing to refresh,
  // so use the stored access token as-is. If it has genuinely been revoked the
  // API call returns a 401 and that real error surfaces to the caller, rather
  // than us pre-emptively failing on a (possibly bogus) local expiry.
  if (!connection.refreshToken) {
    return connection.accessToken;
  }

  const refreshed = await refreshAccessToken(connection.refreshToken);
  const updated = await upsertConnection(
    userId,
    connection.athleteId,
    refreshed,
  );
  return updated.accessToken;
}

export function toPublicConnection(connection: IntervalsConnection | null) {
  if (!connection) {
    return { linked: false as const };
  }

  return {
    linked: true as const,
    athleteId: connection.athleteId,
    scope: connection.scope,
    expiresAt: connection.expiresAt.toISOString(),
    updatedAt: connection.updatedAt.toISOString(),
  };
}

/**
 * "Are the runner's workouts actually coming through?" — the friendly signal we
 * surface instead of a bare connected/not-connected.
 *
 * The intervals.icu API exposes NO way to QUERY whether a COROS/Garmin watch is
 * linked, but the CONNECTED_SERVICE webhook PUSHES that event (stamped as
 * deviceConnectedAt). So before any run we can now say "watch connected, waiting
 * for your first run" (deviceConnected) instead of a vague "are runs coming
 * through?". Once activities arrive that's the end-to-end proof anyway, and
 * `deviceName` (from the activity's FIT metadata, e.g. "COROS PACE 2") is a bonus
 * cue. deviceConnected only covers links made AFTER we subscribed to the webhook;
 * older connections fall back to activity inference (deviceConnected=false).
 *
 * Reads our own mirror table (cheap, indexed) — callers wanting a fresh answer
 * (e.g. right after connecting) should sync first.
 */
export type WatchStatus =
  | { linked: false }
  | { linked: true; runsSeen: false; deviceConnected: boolean }
  | {
      linked: true;
      runsSeen: true;
      totalRuns: number;
      lastRunDate: string;
      lastRunName: string | null;
      deviceName: string | null;
    };

export async function getWatchStatus(userId: string): Promise<WatchStatus> {
  const connection = await getConnectionByUserId(userId);
  if (!connection) {
    return { linked: false };
  }

  const result = await pool.query<{
    total: number;
    last_date: string | null;
    last_name: string | null;
    device_name: string | null;
  }>(
    `SELECT
       (SELECT count(*)::int FROM intervals_activities WHERE user_id = $1) AS total,
       a.start_date::text AS last_date,
       a.name AS last_name,
       NULLIF(btrim(a.raw->>'device_name'), '') AS device_name
     FROM intervals_activities a
     WHERE a.user_id = $1
     ORDER BY a.start_date DESC, a.id DESC
     LIMIT 1`,
    [userId],
  );

  const row = result.rows[0];
  if (!row || !row.last_date) {
    return {
      linked: true,
      runsSeen: false,
      deviceConnected: connection.deviceConnectedAt != null,
    };
  }
  return {
    linked: true,
    runsSeen: true,
    totalRuns: row.total,
    lastRunDate: row.last_date,
    lastRunName: row.last_name,
    deviceName: row.device_name,
  };
}
