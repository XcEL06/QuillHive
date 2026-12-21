#!/usr/bin/env node
/**
 * Guard for `drizzle-kit push` (dev convenience only).
 *
 * Push diffs the live database against the schema and can drop/alter objects
 * with no review and no migration record. It must never run against a
 * remote/production database by accident (the old `dev` script ran
 * `push-force` against whatever DATABASE_URL pointed at).
 *
 * Rules:
 *  - Local DATABASE_URL (localhost / 127.0.0.1 / ::1 / *.local): allowed.
 *  - Anything else: refused unless DB_PUSH_CONFIRM=remote-push-i-understand.
 *  - NODE_ENV=production: always refused (deploys run scripts/migrate.mjs).
 */
const url = process.env.DATABASE_URL ?? "";
if (!url) {
  console.error("DATABASE_URL is not set; refusing to push.");
  process.exit(1);
}
if (process.env.NODE_ENV === "production") {
  console.error(
    "Refusing drizzle-kit push with NODE_ENV=production. Deploys must run migrations: pnpm --filter @workspace/db db:migrate",
  );
  process.exit(1);
}
let host = "";
try {
  host = new URL(url).hostname.toLowerCase();
} catch {
  console.error("DATABASE_URL is not a valid URL; refusing to push.");
  process.exit(1);
}
const isLocal =
  host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local");
if (!isLocal && process.env.DB_PUSH_CONFIRM !== "remote-push-i-understand") {
  console.error(
    `Refusing drizzle-kit push against non-local database host "${host}".\n` +
      "Push can destructively alter a live database with no migration record.\n" +
      "Use migrations instead (pnpm --filter @workspace/db db:migrate), or, if you " +
      "really mean it, re-run with DB_PUSH_CONFIRM=remote-push-i-understand.",
  );
  process.exit(1);
}
console.log(`db push guard: allowed for host "${host}".`);
