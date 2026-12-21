# @workspace/db

Drizzle schema (`src/schema/`) + hand-maintained SQL migrations (`drizzle/`).

## Migrations

- Every `drizzle/NNNN_*.sql` file must be registered in
  `drizzle/meta/_journal.json` with sequential `idx` and strictly
  increasing `when` (drizzle's migrator skips entries whose `when` is not
  greater than the last applied migration).
- Write new migrations idempotently where feasible
  (`IF NOT EXISTS` / guarded `DO` blocks) so they are safe on the
  push-built production database and on re-run.
- Verify before committing: `pnpm --filter @workspace/db db:check-migrations`
  (asserts journal completeness and that every schema table/column is
  created by some migration).
- Run them with `pnpm --filter @workspace/db db:migrate`
  (`scripts/migrate.mjs`; baselines a push-built database through 0053,
  then applies newer migrations). Deploys run this — never push.
- `drizzle-kit push` is local-dev only and guarded by
  `scripts/guard-push.mjs` (non-local hosts refused without
  `DB_PUSH_CONFIRM=remote-push-i-understand`; production always refused).

There is intentionally no drizzle snapshot (`meta/*_snapshot.json`): the
only one that existed was the stale 0000 baseline and `drizzle-kit generate`
already could not run against this journal. Migrations are written by hand
and checked by `db:check-migrations` instead. `database/schema_sync.sql`
(regenerate with `pnpm project:snapshot` from the repo root) is an
emergency additive sync, not the deploy path.
