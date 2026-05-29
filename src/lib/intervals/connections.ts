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
};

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
  };
}

export async function getConnectionByUserId(userId: string) {
  const result = await pool.query<ConnectionRow>(
    `SELECT user_id, athlete_id, access_token, refresh_token, token_type, scope, expires_at, created_at, updated_at
     FROM intervals_connections
     WHERE user_id = $1`,
    [userId],
  );

  if (result.rowCount === 0) {
    return null;
  }

  return mapRow(result.rows[0]);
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
     RETURNING user_id, athlete_id, access_token, refresh_token, token_type, scope, expires_at, created_at, updated_at`,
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
