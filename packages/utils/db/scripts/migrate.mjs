#!/usr/bin/env node
/**
 * Run database migrations (replaces `drizzle-kit push` at deploy/startup).
 *
 * Why not plain `drizzle-kit migrate`: production was originally built with
 * `drizzle-kit push`, so it has the full schema but no migration records.
 * Running the migrator there would try to replay 0000_baseline
 * (CREATE TABLE users ...) and fail. This script baselines such a database
 * first: if the app schema already exists but drizzle.__drizzle_migrations
 * is empty, migrations up to BASELINE_THROUGH are recorded as applied
 * (their effects are already present via push, and 0054 repairs anything
 * push missed), then the migrator applies everything after that.
 *
 * Fresh database: no baselining, all migrations run in journal order.
 * Already-migrated database: plain migrator run, applies only new entries.
 *
 * Usage: DATABASE_URL=postgres://... node scripts/migrate.mjs
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const BASELINE_THROUGH = "0053_spark_background";

const dbDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(dbDir, "drizzle");

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required to run migrations.");
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString: url,
  ...(url.includes("neon.tech") || url.includes("pgbouncer=true")
    ? { ssl: { rejectUnauthorized: false } }
    : {}),
});

try {
  const { rows: existing } = await pool.query(
    `SELECT to_regclass('public.users') AS users,
            to_regclass('drizzle.__drizzle_migrations') AS migrations`,
  );
  let appliedCount = 0;
  if (existing[0].migrations) {
    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
    );
    appliedCount = rows[0].n;
  }

  if (existing[0].users && appliedCount === 0) {
    console.log(
      `Existing schema with no migration records (push-built database): ` +
        `baselining migrations through ${BASELINE_THROUGH}.`,
    );
    const journal = JSON.parse(
      fs.readFileSync(path.join(migrationsDir, "meta/_journal.json"), "utf8"),
    );
    await pool.query("CREATE SCHEMA IF NOT EXISTS drizzle");
    await pool.query(
      `CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
         id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`,
    );
    for (const entry of journal.entries) {
      if (entry.tag > BASELINE_THROUGH) break;
      const sql = fs.readFileSync(path.join(migrationsDir, `${entry.tag}.sql`), "utf8");
      const hash = crypto.createHash("sha256").update(sql).digest("hex");
      await pool.query(
        "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)",
        [hash, entry.when],
      );
    }
  }

  await migrate(drizzle(pool), { migrationsFolder: migrationsDir });
  console.log("Migrations up to date.");
} finally {
  await pool.end();
}
