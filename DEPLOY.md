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
- Existing push-built / hand-applied database (schema present, no migration
  records): automatic migration SQL starts from `0047` (Emmanuel,
  2026-12-27). The migrate script baselines `0000`–`0046` as applied
  (recorded, not executed — push already created that schema), then
  executes `0047` onward in journal order and records each exactly once.
  Every migration from `0047` on is idempotent (statically enforced by
  `db:check-migrations`), so ones already applied by hand re-run as safe
  no-ops and `0054` (the large idempotent schema-repair migration) runs
  for the first time. No manual SQL step is needed. The script prints the
  plan and the exact execution order before running, and an advisory lock
  serialises concurrent deploys.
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

Later migrations continue the same rule: `0063` trust-score visibility,
`0064` trust-score history, `0065` trust-score redesign, `0066` CV
profiles, `0067` support-ticket assignment, `0068` messaging,
`0069` notification aggregation (`group_actor_ids` + dedupe/cursor
indexes) — all idempotent, all executed automatically from `0047`
onward on the next deploy, in journal order.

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
7. Configure email (see "Email" below) and its DNS (SPF/DKIM/DMARC)
   for the sending domain.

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

## Email

One send path for all mail (auth, notifications, digests, support):
`RESEND_API_KEY` if set, otherwise SMTP (`SMTP_HOST`/`SMTP_USER`/
`SMTP_PASS`, all three), otherwise sends report "not configured" —
they never silently succeed. Set one provider, not both.

- Resend: verify the sending domain in Resend (SPF/DKIM records)
  first. Sender is `EMAIL_FROM`, else `MAIL_FROM`, else
  `no-reply@$MAIL_DOMAIN` (default `quillhive.app`). Only send from a
  domain you own and have verified; QuillHive does not own
  quillhive.com, and an unverified sender is rejected/bounces.
- Brevo SMTP (free alternative): `SMTP_HOST=smtp-relay.brevo.com`,
  `SMTP_PORT=587`, `SMTP_SECURE=false` (STARTTLS),
  `SMTP_USER=<Brevo login email>`, `SMTP_PASS=<SMTP key from
  Brevo Settings → SMTP & API, not the account password>`, with the
  sender verified in Brevo. This is also the route for Gmail
  "Send as" for a support address (needs a domain you own; impossible
  on pages.dev).
- Free tiers cap daily sends: notification email defaults are
  deliberately conservative, official broadcasts email only users who
  explicitly enabled it, and AI persona addresses are never emailed.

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

## Resilience runbook (free tier)

### Health endpoints
- `GET /api/healthz` — shallow probe for uptime monitors and host health
  checks. Touches no database/Redis, so monitoring cannot burn Neon
  compute hours or Upstash commands. Returns 503 `draining` during
  graceful shutdown (SIGTERM). The process only listens after migrations
  and DB verification, so "up" implies a healthy deploy.
- `GET /api/health` — deep check, admin-only, cached 30s: DB ping
  (2s bound), cache status, media storage kind, version, uptime.
  Detail endpoints: `/api/health/db|cache|email|ai|cdn|payments` (admin).

### Render free tier: spin-down and the 750-hour budget
- A free Render web service spins down after ~15 minutes without
  inbound traffic; the next request cold-starts it (often ~1 minute).
  `/api/healthz` is shallow (no DB/Redis), so pinging it is cheap, but
  it does not make a spun-down service instant for the first visitor.
- Free instance hours are capped at 750/month per workspace, shared
  across free services. One service kept awake 24/7 uses ~730
  hours/month, so a 5-minute uptime ping that prevents spin-down
  nearly exhausts the budget on its own and leaves nothing for a
  second free service. Decide deliberately: accept cold starts
  (monitor at a longer interval, or monitor only for alerts), or keep
  exactly one free service awake and watch the hours. Do not add
  keep-alive pings to several free services and assume it is free.
- The API also self-pings `/api/healthz` every 10 minutes in
  production when `API_URL` is set, which counts the same way.

### Uptime monitoring (UptimeRobot free)
1. uptimerobot.com → sign up free (no card) → Add New Monitor.
2. Type HTTP(s), URL `https://<api-host>/api/healthz`, interval 5 minutes
   (see the 750-hour note above before using this as a keep-alive).
3. Alert contact: your email. Optional second monitor on
   `https://quillhive.pages.dev` for the web app.

### Database backups (Neon free)
- Before risky changes: Neon console → Branches → Create branch from
  production (instant snapshot, free within plan limits).
- Restore test (do once): create a branch, point a local/staging
  `DATABASE_URL` at it, boot the API, confirm login + a post load.
  An untested backup is a hope, not a backup.
- Production `DATABASE_URL` should be Neon's pooled (`-pooler`) string.

### Error tracking (Sentry free)
1. sentry.io → free plan → create two projects: Node (API) and React (web).
2. API host env: `SENTRY_DSN`, `SENTRY_ENVIRONMENT=production`,
   `SENTRY_TRACES_SAMPLE_RATE=0.05`.
3. Cloudflare Pages build env: `VITE_SENTRY_DSN`,
   `VITE_SENTRY_ENVIRONMENT=production` — then rebuild Pages (VITE_*
   vars are embedded at build time).
Without DSNs Sentry is a no-op; no PII/cookies/headers are sent.

### Cache/queues (Upstash free, optional)
API works without Redis (in-process fallback), but state then dies on
restart and only one instance is safe. To enable:
1. upstash.com → free Redis database (same region as the API host).
2. REST API tab → `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`
   (cache + rate limiting).
3. Connect tab (ioredis) → `BULLMQ_REDIS_URL` as `rediss://…`
   (background jobs). Both point at the same database.

### Media (Cloudinary free)
Set `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` /
`CLOUDINARY_API_SECRET` on the API host so uploads survive API disk
loss and media bytes bypass the API host. Verify `GET /api/health/cdn`.
Do not set `UPLOADS_DIR` on ephemeral hosts (Railway/Render free).

### Fallback host redeploy checklist
Data (Neon) and web (Cloudflare Pages) are independent of the API host,
so an API-host outage is a redeploy, not a rebuild:
1. New service from `XcEL06/QuillHive` main; build
   `pnpm install --frozen-lockfile && pnpm --filter @workspace/api-server build`;
   start `pnpm --filter @workspace/db db:migrate && node apps/api/dist/index.mjs`;
   health check path `/api/healthz`.
2. Copy env vars by NAME from `apps/api/.env.example` (values from the old
   host's dashboard — `DATABASE_URL` and `JWT_SECRET` must be identical).
   Never paste values into chat/tickets. Leave `PORT` to the host;
   leave `API_URL` unset until the new public URL exists, then set it.
3. Point Cloudflare Pages `VITE_API_URL` at the new API URL and redeploy
   Pages. Update Flutterwave/Stripe webhook URLs to the new origin.
4. Verify in order: `/api/healthz` 200 → migration logs clean → login →
   create post → profile-picture upload → admin toggles (earnings OFF).
5. Rollback: redeploy the previous commit on the host (migrations are
   additive/idempotent; never hand-edit production schema to roll back).
