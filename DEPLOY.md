# QuillHive Deployment

## Canonical deployment (one story)

| Piece | Canonical host | Config |
|---|---|---|
| Web (React SPA) | Cloudflare Pages — https://quillhive.pages.dev | build `pnpm --filter @workspace/quillhive build`, output `apps/web/dist` |
| API (Express + Socket.io) | Render — blueprint at repo-root `render.yaml` | build API, start = migrate, then `node apps/api/dist/index.mjs` |
| Database | PostgreSQL (Neon/Render/Railway) | migrations only, see below |
| Public web (SEO/OG + landing) | any Node host, `node apps/public-web/server.mjs` | env in `apps/public-web/.env.example` |

Alternatives kept in-repo but NOT canonical: Railway (`apps/api/railway.toml`,
`apps/web/railway.toml` — web start is `node serve-dist.mjs`, which honors
`$PORT`), Vercel rewrite (`apps/web/vercel.json`). Pick one host per piece;
do not run two web/API stories at once. `APP_URL` must be the canonical
frontend origin (`https://quillhive.pages.dev`); legacy aliases
`PUBLIC_APP_URL`/`FRONTEND_URL`, if set, must equal it.

## Database: migrations, never push

Deploys run migrations before the new API starts:

```sh
pnpm --filter @workspace/db db:migrate
```

- Fresh database: all migrations run in journal order
  (`packages/utils/db/drizzle/`, registered in `meta/_journal.json`).
- Existing push-built database (schema present, no migration records): the
  migrate script baselines migrations through `0053_spark_background` as
  applied, then applies `0054+`. `0054` is an idempotent repair migration
  that creates any table/column/index/FK push missed, so baselining cannot
  skip needed schema.
- `drizzle-kit push` is a local-dev convenience only and is guarded:
  non-local `DATABASE_URL` is refused unless
  `DB_PUSH_CONFIRM=remote-push-i-understand`, and production always refuses.
  Never put push in a build/start command — it diffs and can drop live
  objects with no review and no migration record.
- `database/schema_sync.sql` (regenerate: `pnpm project:snapshot`) is an
  emergency additive sync for manual use in a SQL editor. It is not the
  deploy path and does not replace migrations.

### Migration order for the December 2026 fix pass

Run in this order (the migrate script does it for you):

1. `0049_ad_campaigns` — ad campaigns/events tables.
2. `0050_notification_system_actor` — nullable notification actor.
3. `0051_notification_prefs_column` — notification prefs column.
4. `0052_like_reaction_type` — reaction types. **Required before/with the
   API deploy that reads it.**
5. `0053_spark_background` — Spark backgrounds. Same requirement.
6. `0054_schema_repair_baseline` — idempotent completion of the whole
   schema (37 tables + columns previously created only by push), incl.
   `ai_network_state`. No-op where objects already exist; never drops data.
7. `0055_money_columns_numeric` — money columns `real` → `numeric(14,2)`
   (exact cents; idempotent, rounds stored floats to the nearest cent).
8. `0056_users_is_ai` — `users.is_ai` + backfill from the reserved
   `@ai-agents.invalid` AI email domain.
9. `0057_drop_challenges_collections` — **non-destructive no-op**.
   Challenges/Collections were removed as code/routes/nav only; their
   tables and existing data are deliberately left untouched in the
   database. No migration in this set drops tables or deletes data.
10. `0058_money_workspace_payments` — commission/earnings/withdrawal/
    project-draft columns and tables (additive, idempotent).

Also journaled in this pass (previously missing from the journal, so the
migrator never ran them): `0006`, `0018`, `0021`, `0036`. On a database
already past them they are baselined/skipped and `0054` covers their schema
effects; on a fresh database they run in order.

Verify coverage any time (no database needed):

```sh
pnpm --filter @workspace/db db:check-migrations
```

## First deploy

1. Provision PostgreSQL; set env vars (see `apps/api/.env.example` —
   required: `DATABASE_URL`, `JWT_SECRET` ≥32 chars, `PORT`, `APP_URL`).
   There is no `REFRESH_SECRET`/`SESSION_SECRET`; tokens derive from
   `JWT_SECRET`.
2. `pnpm install --frozen-lockfile && pnpm --filter @workspace/api-server build`
3. `pnpm --filter @workspace/db db:migrate`
4. Start the API; check `GET /api/healthz` → `200 {status:"ok"}`.
5. Make yourself super-admin:
   `UPDATE users SET role='super_admin' WHERE email='your@email.com';`
6. Deploy web to Cloudflare Pages; set `VITE_*` build vars
   (`apps/web/.env.example`), then trigger a fresh build after any change.
7. Configure email DNS (SPF/DKIM/DMARC) for the sending domain.

## Every subsequent deploy

1. Build API + web.
2. Run `db:migrate` (safe to re-run; applies only new migrations).
3. Restart API / publish web. If users see chunk-load errors after a web
   deploy, a hard refresh fetches the new app shell.

## Webhooks to configure at the providers

Point each provider at the API origin (`API_URL`); secrets must match env:

- Flutterwave → `POST ${API_URL}/api/payments/webhook` (generic payments),
  `POST ${API_URL}/api/boost/webhook` (boosts),
  `POST ${API_URL}/api/ads/flutterwave/webhook` (ad campaigns).
  Secret: `FLW_WEBHOOK_SECRET`.
- Stripe → `POST ${API_URL}/api/boost/stripe/webhook` (boosts),
  `POST ${API_URL}/api/ads/stripe/webhook` (ad campaigns).
  Secret: `STRIPE_WEBHOOK_SECRET` (raw-body signature verification).
- Ad/boost payment verification also runs on buyer return; webhooks are
  the backstop, so configure them — do not rely on the return page alone.
  If a route moves, update this file in the same change.

## Uploads

Set all three `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` /
`CLOUDINARY_API_SECRET` on the API service (signed server-side uploads, no
preset), or set `UPLOADS_DIR` to a persistent volume. With neither,
production uploads fail with a clear 503. Verify: `GET /api/health/cdn`.
Local files are written to and served from the same directory
(`UPLOADS_DIR`, else `<cwd>/uploads`, served at `/uploads`).

## AI network

Optional plugin (`apps/api/src/plugins/aiNetwork.mjs`, copied into
`dist/plugins/` by the API build). Gates: `AI_NETWORK_ENABLED=true` loads
it (startup fails loudly if enabled but unloadable), `AI_ADMIN_TOKEN`
(≥16 chars) unlocks `/ai-network`, `AI_NETWORK_LIVE=true` actually posts.
Run exactly one API instance with it live: state is one version-guarded
JSON blob and a second instance's saves are refused rather than silently
overwriting. Full env list in `apps/api/.env.example`.

## Translation

No key required: MyMemory (free; `MYMEMORY_EMAIL` raises quota) →
LibreTranslate (only if `LIBRETRANSLATE_URL` set) → Anthropic (only if
`ANTHROPIC_API_KEY` set). `TRANSLATE_PROVIDERS` sets the order.

## Error monitoring

API: `SENTRY_DSN`, `SENTRY_ENVIRONMENT=production`,
`SENTRY_TRACES_SAMPLE_RATE=0.05` on the API host. Web: `VITE_SENTRY_*` in
the Cloudflare Pages build env (embedded at build time — rebuild after
setting). Without a DSN, Sentry is disabled and behavior is unchanged.

## Services / ports (local)

| Service | Port | Command |
|---|---|---|
| API | 9000 | `pnpm --filter @workspace/api-server dev` (migrates, builds, starts) |
| Web | 5173 | `pnpm --filter @workspace/quillhive dev` |
| Public web | 3001 | `node apps/public-web/server.mjs` |
