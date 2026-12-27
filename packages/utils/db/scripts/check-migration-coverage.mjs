#!/usr/bin/env node
/**
 * Static migration-coverage check (no database needed).
 *
 * Asserts that a fresh database can be rebuilt from migrations alone:
 *  1. Every drizzle/*.sql file is registered in meta/_journal.json, journal
 *     idx values are sequential, and `when` timestamps strictly increase
 *     (drizzle's migrator skips entries whose `when` is not greater than the
 *     last applied migration, so a non-monotonic journal silently drops
 *     migrations on partially-migrated databases).
 *  2. Every table in src/schema/*.ts is created by some migration.
 *  3. Every column in src/schema/*.ts appears in a CREATE TABLE body or an
 *     ADD COLUMN for that table in some migration.
 *  4. No migration drops a table that still exists in the schema.
 *
 * Run: node scripts/check-migration-coverage.mjs   (exit 1 on any gap)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dbDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const schemaDir = path.join(dbDir, "src/schema");
const migrationsDir = path.join(dbDir, "drizzle");

const problems = [];

// ---- schema tables/columns -------------------------------------------------
const COLUMN_TYPES =
  "serial|bigserial|integer|bigint|smallint|varchar|char|text|boolean|timestamp|date|time|real|doublePrecision|numeric|jsonb|json|uuid|interval|bytea";
const schema = new Map(); // table -> Set(column)
for (const file of fs.readdirSync(schemaDir).filter((f) => f.endsWith(".ts"))) {
  const text = fs.readFileSync(path.join(schemaDir, file), "utf8");
  const parts = text.split(/pgTable\(\s*["']([^"']+)["']/);
  for (let i = 1; i < parts.length; i += 2) {
    const table = parts[i];
    const body = parts[i + 1] ?? "";
    const cols = schema.get(table) ?? new Set();
    for (const m of body.matchAll(new RegExp(`\\b(?:${COLUMN_TYPES})\\(\\s*["']([^"']+)["']`, "g"))) {
      cols.add(m[1]);
    }
    schema.set(table, cols);
  }
}

// ---- migrations ------------------------------------------------------------
const sqlFiles = fs
  .readdirSync(migrationsDir)
  .filter((f) => f.endsWith(".sql"))
  .sort();
const journal = JSON.parse(
  fs.readFileSync(path.join(migrationsDir, "meta/_journal.json"), "utf8"),
);
const tags = journal.entries.map((e) => e.tag);
for (const file of sqlFiles) {
  const tag = file.replace(/\.sql$/, "");
  if (!tags.includes(tag)) problems.push(`migration file not in journal: ${file}`);
}
for (const tag of tags) {
  if (!sqlFiles.includes(`${tag}.sql`)) problems.push(`journal entry has no file: ${tag}`);
}
journal.entries.forEach((entry, i) => {
  if (entry.idx !== i) problems.push(`journal idx ${entry.idx} at position ${i} (${entry.tag})`);
  if (i > 0 && entry.when <= journal.entries[i - 1].when) {
    problems.push(
      `journal 'when' not strictly increasing: ${journal.entries[i - 1].tag} -> ${entry.tag}`,
    );
  }
});

const created = new Map(); // table -> Set(column) from CREATE TABLE bodies
const added = new Map(); // table -> Set(column) from ADD COLUMN
const dropped = new Set();
const addTo = (map, table, col) => {
  if (!map.has(table)) map.set(table, new Set());
  if (col) map.get(table).add(col);
};
for (const file of sqlFiles) {
  const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
  for (const m of sql.matchAll(
    /CREATE TABLE(?: IF NOT EXISTS)?\s+"?([a-z_0-9]+)"?\s*\(([\s\S]*?)\n\);/gi,
  )) {
    const [, table, body] = m;
    addTo(created, table, null);
    for (const line of body.split("\n")) {
      const cm = line.trim().match(/^"?([a-z_0-9]+)"?\s+(?:serial|bigserial|integer|bigint|smallint|varchar|char|text|boolean|timestamp|date|time|real|double|numeric|jsonb|json|uuid|interval|bytea)\b/i);
      if (cm) addTo(created, table, cm[1]);
    }
  }
  for (const m of sql.matchAll(
    /ALTER TABLE\s+"?([a-z_0-9]+)"?\s+ADD COLUMN(?: IF NOT EXISTS)?\s+"?([a-z_0-9]+)"?/gi,
  )) {
    addTo(added, m[1], m[2]);
  }
  for (const m of sql.matchAll(/DROP TABLE(?: IF EXISTS)?\s+"?([a-z_0-9]+)"?/gi)) {
    dropped.add(m[1]);
  }
}

for (const [table, cols] of schema) {
  if (!created.has(table)) {
    problems.push(`schema table created by no migration: ${table}`);
    continue;
  }
  const covered = new Set([...(created.get(table) ?? []), ...(added.get(table) ?? [])]);
  for (const col of cols) {
    if (!covered.has(col)) problems.push(`schema column covered by no migration: ${table}.${col}`);
  }
  if (dropped.has(table)) problems.push(`migration drops schema table: ${table}`);
}

// ---- idempotency from 0047 onward -------------------------------------------
// Automatic migration SQL starts at 0047 (see migrate-plan.mjs): on the
// push-built production database those migrations execute even where they
// were already applied by hand, so every statement from 0047 on must be
// safe to re-run. Guarded forms only: IF NOT EXISTS / IF EXISTS, DO blocks
// with pg_constraint/information_schema checks, INSERT ... ON CONFLICT,
// and UPDATEs whose WHERE clause makes them converge (reviewed manually;
// this check flags the mechanically detectable unguarded DDL).
const UNGUARDED = [
  [/CREATE TABLE(?! IF NOT EXISTS)/gi, "CREATE TABLE without IF NOT EXISTS"],
  [/CREATE (?:UNIQUE )?INDEX(?! IF NOT EXISTS)/gi, "CREATE INDEX without IF NOT EXISTS"],
  [/ADD COLUMN(?! IF NOT EXISTS)/gi, "ADD COLUMN without IF NOT EXISTS"],
  [/DROP COLUMN(?! IF EXISTS)/gi, "DROP COLUMN without IF EXISTS"],
  [/DROP TABLE(?! IF EXISTS)/gi, "DROP TABLE without IF EXISTS"],
];
for (const file of sqlFiles) {
  if (Number(file.slice(0, 4)) < 47) continue;
  const sql = fs
    .readFileSync(path.join(migrationsDir, file), "utf8")
    .replace(/--.*$/gm, "");
  for (const [pattern, label] of UNGUARDED) {
    if (pattern.test(sql)) problems.push(`non-idempotent migration ${file}: ${label}`);
    pattern.lastIndex = 0;
  }
  for (const m of sql.matchAll(/INSERT INTO[\s\S]*?;/gi)) {
    if (!/ON CONFLICT/i.test(m[0])) {
      problems.push(`non-idempotent migration ${file}: INSERT without ON CONFLICT`);
    }
  }
}

if (problems.length) {
  console.error(`Migration coverage check FAILED (${problems.length} problem(s)):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(
  `Migration coverage OK: ${schema.size} schema tables, ${sqlFiles.length} migrations, journal complete and monotonic.`,
);
