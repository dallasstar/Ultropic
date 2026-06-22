// DB smoke test runner: bootstrap a throwaway Postgres (Better Auth schema +
// app migrations), seed a representative graph, then run the read-path smoke
// test. Catches runtime SQL regressions (ambiguous columns, syntax, missing
// columns) that tsc / `next build` can't see.
//
// Point it at a disposable database via TEST_DATABASE_URL (it DROPs and
// recreates the public schema). Never aim it at a real database.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..", "..");

const dbUrl =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  "postgresql://postgres:postgres@localhost:5432/ultropic_test";

// db.ts only enables SSL when NODE_ENV=production; "test" keeps it off for a
// local/CI Postgres, and the app modules read DATABASE_URL at import.
const env = { ...process.env, DATABASE_URL: dbUrl, NODE_ENV: "test" };

function step(label, cmd, args) {
  console.log(`\n▶ ${label}`);
  const r = spawnSync(cmd, args, { cwd: root, env, stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`✗ ${label} failed (exit ${r.status})`);
    process.exit(r.status ?? 1);
  }
}

async function withPool(fn) {
  const pool = new pg.Pool({ connectionString: dbUrl });
  try {
    await fn(pool);
  } finally {
    await pool.end();
  }
}

const masked = dbUrl.replace(/:\/\/[^@]*@/, "://***@");
console.log(`DB smoke test → ${masked}`);

// Clean slate so reruns are deterministic (CI gets a fresh DB anyway).
await withPool((pool) =>
  pool.query("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;"),
);

// Run the same npm scripts the deploy runs, so CI exercises the real commands
// (the pinned local `auth` CLI + the ledgered migration runner) rather than a
// drifting `npx auth@latest`.
step("auth:migrate (Better Auth schema)", "npm", ["run", "auth:migrate"]);
step("db:migrate (app migrations)", "npm", ["run", "db:migrate"]);

const seedSql = readFileSync(join(__dirname, "seed.sql"), "utf8");
await withPool((pool) => pool.query(seedSql));
console.log("✓ seeded representative data");

step("smoke test", "node", [
  "--import",
  "tsx",
  "--test",
  "scripts/test-db/smoke.test.ts",
]);

console.log("\n✓ DB smoke test passed");
