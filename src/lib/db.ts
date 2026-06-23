import { Pool, type PoolClient, types } from "pg";

// Anything you can run a query on: the shared pool OR a checked-out client held
// open for a transaction. DB helpers accept `db: Queryable = pool` so the same
// function works standalone (pool) or enlisted in a caller's transaction (client).
export type Queryable = Pool | PoolClient;

// DATE columns (oid 1082) come back as the literal 'YYYY-MM-DD' string, not a
// JS Date. node-postgres otherwise parses DATE at *server-local* midnight, so
// every date-only value (workout_date, start_date) silently shifts a day on
// any non-UTC host (e.g. local dev on an SGT machine). Timestamps (timestamptz)
// are unaffected and still parse to Date.
types.setTypeParser(1082, (value) => value);

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  console.warn("DATABASE_URL is not set. Better Auth will fail until it is configured.");
}

function isLocalConnectionString(value: string | undefined) {
  if (!value) return false;
  try {
    const host = new URL(value).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

declare global {
  var ultropicPgPool: Pool | undefined;
}

export const pool =
  globalThis.ultropicPgPool ??
  new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    // One runaway query must not pin a pooled connection indefinitely.
    statement_timeout: 15_000,
    ssl:
      process.env.NODE_ENV === "production" && !isLocalConnectionString(connectionString)
        ? { rejectUnauthorized: false }
        : undefined,
  });

if (process.env.NODE_ENV !== "production") {
  globalThis.ultropicPgPool = pool;
}
