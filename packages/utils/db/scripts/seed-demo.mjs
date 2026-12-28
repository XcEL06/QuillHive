/**
 * LOCAL PREVIEW demo seed — clearly labelled sample data so the real
 * logged-in interface can be previewed with posts/groups/signups.
 *
 * Safety: refuses production and any non-local DATABASE_URL unless
 * SEED_DEMO_CONFIRM=local-preview is set explicitly (e.g. a throwaway
 * Neon branch). Never run against production. Idempotent: demo users
 * are keyed by reserved @demo.quillhive.local emails, ON CONFLICT DO
 * NOTHING, so re-running adds nothing twice.
 *
 * Usage (from repo root):
 *   DATABASE_URL=postgresql://localhost/quillhive_preview \
 *     pnpm --filter @workspace/db exec node scripts/seed-demo.mjs
 * Demo logins (local only): demo_admin / demo_writer, password demo1234.
 */
import { randomBytes, scryptSync } from "crypto";
import pg from "pg";

const url = process.env.DATABASE_URL ?? "";
if (process.env.NODE_ENV === "production") {
  console.error("Refusing: NODE_ENV=production. Demo seed is local-preview only.");
  process.exit(1);
}
let host = "";
try { host = new URL(url).hostname; } catch { /* handled below */ }
const isLocal = ["localhost", "127.0.0.1", "::1"].includes(host);
if (!url || (!isLocal && process.env.SEED_DEMO_CONFIRM !== "local-preview")) {
  console.error(
    "Refusing: DATABASE_URL must point at a local database, or set " +
    "SEED_DEMO_CONFIRM=local-preview for a throwaway preview branch. " +
    "Never seed demo data into production.",
  );
  process.exit(1);
}

function hashPassword(password) {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt:${salt.toString("hex")}:${key.toString("hex")}`;
}

const DEMO_PASSWORD = "demo1234";
// Spread signups over countries/days so the admin dashboard has shape.
const PEOPLE = [
  ["demo_admin", "Demo Admin", "super_admin", "NG", 0],
  ["demo_writer", "Adaeze Demo", "user", "NG", 1],
  ["demo_poet", "Chidi Demo", "user", "NG", 3],
  ["demo_designer", "Mariam Demo", "user", "GH", 5],
  ["demo_dev", "Tunde Demo", "user", "KE", 8],
  ["demo_teacher", "Funmi Demo", "user", "GB", 12],
  ["demo_founder", "Kofi Demo", "user", "US", 20],
];
const POSTS = [
  ["demo_writer", "The market at dawn", "article", "Before the generators wake, the market already knows your name…"],
  ["demo_poet", "Rain on zinc roofs", "poem", "Rain writes its small letters on every roof in the street…"],
  ["demo_designer", null, "post", "Shipped my first portfolio today. Feedback welcome, be kind and specific."],
  ["demo_dev", "Building in public, week 4", "article", "Four weeks of small commits beat one weekend of big plans."],
  ["demo_teacher", null, "post", "What is one thing school never taught you about money?"],
];

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const ids = {};
  for (const [username, displayName, role, country, daysAgo] of PEOPLE) {
    const { rows } = await client.query(
      `INSERT INTO users (username, email, password_hash, display_name, role,
         email_verified, signup_country, last_known_country, country, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,true,$6,$6,$6, now() - ($7::int * interval '1 day'), now())
       ON CONFLICT (email) DO UPDATE SET signup_country = EXCLUDED.signup_country
       RETURNING id`,
      [username, `${username}@demo.quillhive.local`, hashPassword(DEMO_PASSWORD), displayName, role, country, daysAgo],
    );
    ids[username] = rows[0].id;
  }
  for (const [username, title, type, content] of POSTS) {
    await client.query(
      `INSERT INTO posts (author_id, title, type, content, is_published, created_at, updated_at)
       SELECT $1,$2,$3,$4,true, now(), now()
       WHERE NOT EXISTS (SELECT 1 FROM posts WHERE author_id=$1 AND content=$4)`,
      [ids[username], title, type, content],
    );
  }
  await client.query(
    `INSERT INTO groups (slug, name, description, creator_id, privacy, type)
     VALUES ('demo-writers-circle','Demo Writers Circle','Sample group for local preview only.',$1,'open','public')
     ON CONFLICT DO NOTHING`,
    [ids.demo_writer],
  ).catch(() => { /* groups schema varies; preview still works without it */ });
  console.log("Demo seed done. Local logins: demo_admin / demo_writer, password demo1234 (local preview only).");
} finally {
  await client.end();
}
