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
 * So an existing-schema database with no migration records is baselined
 * through 0046 (recorded as applied, not executed — push already created
 * that schema) and then 0047 onward actually executes. Every migration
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
import { planMigrations } from "./migrate-plan.mjs";

const dbDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(dbDir, "drizzle");

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required to run migrations.");
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString: url,
  max: 1,
  ...(url.includes("neon.tech") || url.includes("pgbouncer=true")
    ? { ssl: { rejectUnauthorized: false } }
    : {}),
});

const client = await pool.connect();
try {
  // One migrator at a time, across every instance sharing this database.
  await client.query("SELECT pg_advisory_lock(hashtext('quillhive_db_migrate'))");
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

    const journal = JSON.parse(
      fs.readFileSync(path.join(migrationsDir, "meta/_journal.json"), "utf8"),
    );
    const plan = planMigrations({
      hasAppSchema: Boolean(existing[0].users),
      appliedCount,
      lastAppliedWhen,
      journal,
    });
    console.log(`Migration plan: ${plan.reason}.`);
    if (plan.baseline.length) {
      console.log(`Baselining (record only): ${plan.baseline[0]} .. ${plan.baseline.at(-1)}`);
    }
    console.log(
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
          await client.query(
            "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)",
            [hash, entry.when],
          );
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    await migrate(drizzle(client), { migrationsFolder: migrationsDir });
    console.log("Migrations up to date.");
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('quillhive_db_migrate'))");
  }
} finally {
  client.release();
  await pool.end();
}
