import { spawn, spawnSync, type SpawnOptions } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

const { Pool } = pg;

export const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const DEFAULT_DATABASE_URL =
  "postgresql://postgres:postgres@localhost:5432/ultropic_screenshots";
const DEFAULT_BASE_URL = "http://127.0.0.1:3310";
const DEFAULT_SECRET = "ultropic-screenshot-secret-that-is-long-enough";

export type ScreenshotEnv = {
  databaseUrl: string;
  baseUrl: string;
  authSecret: string;
};

export function getScreenshotEnv(): ScreenshotEnv {
  return {
    databaseUrl:
      process.env.SCREENSHOT_DATABASE_URL ??
      process.env.TEST_DATABASE_URL ??
      DEFAULT_DATABASE_URL,
    baseUrl: process.env.SCREENSHOT_BASE_URL ?? DEFAULT_BASE_URL,
    authSecret: process.env.BETTER_AUTH_SECRET ?? DEFAULT_SECRET,
  };
}

export function toProcessEnv(
  env: ScreenshotEnv,
  nodeEnv: "production" | "test" = "test",
): NodeJS.ProcessEnv {
  return {
    ...process.env,
    DATABASE_URL: env.databaseUrl,
    BETTER_AUTH_URL: env.baseUrl,
    BETTER_AUTH_SECRET: env.authSecret,
    NODE_ENV: nodeEnv,
    ULTROPIC_SCREENSHOT_MODE: "true",
  };
}

export function assertLocalDatabaseUrl(databaseUrl: string) {
  const parsed = new URL(databaseUrl);
  const safeHosts = new Set(["localhost", "127.0.0.1", "::1"]);
  if (!safeHosts.has(parsed.hostname)) {
    throw new Error(
      `Refusing to reset non-local screenshot database host: ${parsed.hostname}`,
    );
  }
  const dbName = parsed.pathname.replace(/^\//, "").toLowerCase();
  if (!dbName || /prod|production|staging/.test(dbName)) {
    throw new Error(`Refusing suspicious screenshot database name: ${dbName}`);
  }
}

export async function resetPublicSchema(databaseUrl: string) {
  assertLocalDatabaseUrl(databaseUrl);
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await pool.query("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
  } finally {
    await pool.end();
  }
}

export async function withPool<T>(
  databaseUrl: string,
  fn: (pool: pg.Pool) => Promise<T>,
) {
  assertLocalDatabaseUrl(databaseUrl);
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

export function runChecked(
  label: string,
  command: string,
  args: string[],
  options: SpawnOptions,
) {
  console.log(`\n▶ ${label}`);
  const result = spawnSync(command, args, {
    cwd: rootDir,
    stdio: "inherit",
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`${label} failed with exit ${result.status}`);
  }
}

export async function waitForHttp(url: string, timeoutMs = 60_000) {
  const started = Date.now();
  let lastError: unknown = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url, { redirect: "manual" });
      if (response.status < 500) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastError)}`);
}

export function buildScreenshotApp(env: ScreenshotEnv) {
  runChecked("Build screenshot app", "npm", ["run", "build"], {
    env: toProcessEnv(env, "production"),
  });
}

export function startAppServer(env: ScreenshotEnv) {
  const url = new URL(env.baseUrl);
  const child = spawn(
    "npm",
    [
      "run",
      "start",
      "--",
      "--hostname",
      url.hostname,
      "--port",
      url.port || "3000",
    ],
    {
      cwd: rootDir,
      env: toProcessEnv(env, "production"),
      stdio: "inherit",
    },
  );
  return child;
}

export async function ensureOutputDir(...parts: string[]) {
  const dir = join(rootDir, ...parts);
  await mkdir(dir, { recursive: true });
  return dir;
}
