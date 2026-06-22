import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(__dirname, "..", "migrations");

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is required to run migrations.");
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString,
  ssl:
    process.env.NODE_ENV === "production"
      ? { rejectUnauthorized: false }
      : undefined,
});

// Ledger of applied migrations. Before this existed the runner re-applied every
// .sql file on every deploy — safe (each migration is idempotent) but the
// per-deploy cost grew with every new file. The first run after introducing the
// ledger re-applies everything once (still idempotent) and records each
// filename; from then on only files not yet recorded run, so deploy cost is
// O(new migrations) instead of O(all migrations).
const LEDGER_DDL = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    filename TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`;

async function main() {
  const client = await pool.connect();
  try {
    await client.query(LEDGER_DDL);

    const applied = new Set(
      (
        await client.query("SELECT filename FROM schema_migrations")
      ).rows.map((row) => row.filename),
    );

    // Lexical order is load-bearing: later migrations depend on earlier ones
    // (e.g. 028 backfills tables created by 026/027).
    const files = readdirSync(migrationsDir)
      .filter((name) => name.endsWith(".sql"))
      .sort();

    let ran = 0;
    for (const file of files) {
      if (applied.has(file)) {
        console.log(`Skipping ${file} (already applied)`);
        continue;
      }

      const sql = readFileSync(join(migrationsDir, file), "utf8");
      console.log(`Applying ${file}...`);

      // The migration and its ledger row commit together, so a crash mid-run
      // never records a file that didn't fully apply (and never leaves a file
      // applied-but-unrecorded). A failure rolls back and stops the run; the
      // next deploy resumes at this same file. No migration uses a statement
      // that can't run inside a transaction block (CONCURRENTLY/VACUUM/etc.).
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (filename) VALUES ($1)",
          [file],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }

      console.log(`Applied ${file}`);
      ran += 1;
    }

    console.log(
      `Migrations complete: ${ran} applied, ${files.length - ran} already up to date.`,
    );
  } finally {
    client.release();
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await pool.end();
  });
