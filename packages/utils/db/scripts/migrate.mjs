#!/usr/bin/env node
/**
 * Run database migrations (replaces `drizzle-kit push` at deploy/startup).
 *
 * Why not plain `drizzle-kit migrate`: production was originally built with
 * `drizzle-kit push`, so it has the full schema but no migration records,
 * and later migrations were applied by hand in a SQL editor (all except
 * the large 0054). Running the migrator there would try to replay
 * 0000_baseline (CREATE TABLE users ...) and fail.
 *
 * Emmanuel's rule (2026-12-27): automatic migration SQL starts from 0047.
 * So a database whose schema probes prove the 0046-era schema exists,
 * even when migration records exist but lag behind it (production stops
 * at 0001; the 2027-01-01 deploy replayed 0002 and crashed on the
 * already-existing messages.delivered_at), has its missing records
 * through 0046 baselined (recorded as applied, not executed, push
 * already created that schema) and then 0047 onward actually executes.
 * Every migration
 * from 0047 on is idempotent (enforced statically by
 * check-migration-coverage.mjs), so re-executing hand-applied ones is a
 * safe no-op, 0054 runs for the first time, and drizzle records each
 * migration exactly once. Later deploys apply only newer entries.
 *
 * Fresh database: no baselining, all migrations run in journal order.
 * Already-migrated database: plain migrator run, applies only new entries.
 *
 * A session advisory lock serialises concurrent deploys so two instances
 * cannot race the baseline inserts or the migrator.
 *
 * Usage: DATABASE_URL=postgres://... pnpm --filter @workspace/db db:migrate
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { SCHEMA_MARKERS, planMigrations } from "./migrate-plan.mjs";
import { resolveDatabaseConnection } from "../src/databaseSsl.mjs";
import { acquireAdvisoryLock, migrateTimeouts } from "./migrate-timeouts.mjs";

const startedAt = Date.now();
const log = (msg) => console.log(`[migrate +${Math.round((Date.now()-startedAt)/1000)}s] ${msg}`);

const dbDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(dbDir, "drizzle");

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required to run migrations.");
  process.exit(1);
}

// Same verified-TLS resolution as the app pool (databaseSsl.mjs):
// migrations carry DDL, so an unauthenticated connection is not OK.
const resolvedDb = resolveDatabaseConnection(url);
const timeouts = migrateTimeouts();
log(`starting (connect ${timeouts.connectMs}ms, advisory wait ${timeouts.advisoryWaitMs}ms, lock ${timeouts.lockMs}ms, statement ${timeouts.statementMs}ms)`);
const pool = new pg.Pool({
  connectionString: resolvedDb.connectionString,
  max: 1,
  connectionTimeoutMillis: timeouts.connectMs,
  query_timeout: timeouts.statementMs + timeouts.lockMs,
  ...(resolvedDb.ssl !== undefined ? { ssl: resolvedDb.ssl } : {}),
});
pool.on("error", (err) => console.error(`[migrate] pool error: ${err.message}`));

let client;
try {
  client = await pool.connect();
  log("connected");
  // Finite lock/statement waits: a lock held by the old instance must
  // fail this deploy fast with a named error, never hang the port scan.
  await client.query("SELECT set_config('lock_timeout', $1, false), set_config('statement_timeout', $2, false), set_config('idle_in_transaction_session_timeout', $3, false)",
    [`${timeouts.lockMs}ms`, `${timeouts.statementMs}ms`, `${timeouts.statementMs}ms`]);
  // One migrator at a time, across every instance sharing this database.
  // Try-lock with a deadline: the old blocking pg_advisory_lock is what
  // hung the 2027-01-01 deploy with no log output.
  await acquireAdvisoryLock(client, { waitMs: timeouts.advisoryWaitMs, log });
  log("advisory lock acquired");
  try {
    const { rows: existing } = await client.query(
      `SELECT to_regclass('public.users') AS users,
              to_regclass('drizzle.__drizzle_migrations') AS migrations`,
    );
    let appliedCount = 0;
    let lastAppliedWhen = null;
    if (existing[0].migrations) {
      const { rows } = await client.query(
        "SELECT count(*)::int AS n, max(created_at)::bigint AS last FROM drizzle.__drizzle_migrations",
      );
      appliedCount = rows[0].n;
      lastAppliedWhen = rows[0].last === null ? null : Number(rows[0].last);
    }

    // Probe for 0046-era schema markers: production's records stop at
    // 0001 while its schema is far ahead, so record count alone cannot
    // decide baselining (that mismatch crashed the 2027-01-01 deploy).
    let markersFound = [];
    if (existing[0].users) {
      const { rows } = await client.query(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_schema = 'public'
            AND (table_name, column_name) IN (${SCHEMA_MARKERS.map((_, i) => `($${2 * i + 1}, $${2 * i + 2})`).join(", ")})`,
        SCHEMA_MARKERS.flatMap((m) => [m.table, m.column]),
      );
      markersFound = rows.map((r) => `${r.table_name}.${r.column_name}`);
    }

    const journal = JSON.parse(
      fs.readFileSync(path.join(migrationsDir, "meta/_journal.json"), "utf8"),
    );
    const plan = planMigrations({
      hasAppSchema: Boolean(existing[0].users),
      appliedCount,
      lastAppliedWhen,
      markersFound,
      journal,
    });
    log(`Migration plan: ${plan.reason}.`);
    if (plan.baseline.length) {
      log(`Baselining (record only): ${plan.baseline[0]} .. ${plan.baseline.at(-1)}`);
    }
    log(
      plan.run.length
        ? `Executing in order:\n${plan.run.map((tag) => `  - ${tag}`).join("\n")}`
        : "Nothing to execute.",
    );

    if (plan.baseline.length) {
      await client.query("BEGIN");
      try {
        await client.query("CREATE SCHEMA IF NOT EXISTS drizzle");
        await client.query(
          `CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
             id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`,
        );
        for (const entry of journal.entries) {
          if (!plan.baseline.includes(entry.tag)) continue;
          const sql = fs.readFileSync(path.join(migrationsDir, `${entry.tag}.sql`), "utf8");
          const hash = crypto.createHash("sha256").update(sql).digest("hex");
          // Exactly once: never duplicate a record that already exists.
          await client.query(
            `INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
             SELECT $1, $2
              WHERE NOT EXISTS (
                SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at = $2
              )`,
            [hash, entry.when],
          );
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    if (plan.run.length) log(`executing ${plan.run.length} migration(s) via drizzle migrator...`);
    await migrate(drizzle(client), { migrationsFolder: migrationsDir });
    log("Migrations up to date.");
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('quillhive_db_migrate'))").catch(() => {});
  }
} catch (err) {
  console.error(`[migrate] FAILED after ${Math.round((Date.now()-startedAt)/1000)}s: ${err.message}`);
  console.error("[migrate] API will not start on a half-migrated schema. Fix the cause above, then redeploy. Migrations are idempotent, so re-running is safe.");
  process.exitCode = 1;
} finally {
  client?.release();
  await pool.end().catch(() => {});
}
