# QuillHive Deployment

## Canonical deployment (one story)

| Piece | Canonical host | Config |
|---|---|---|
| Web (React SPA) | Cloudflare Pages, https://quillhive.pages.dev | build `pnpm --filter @workspace/quillhive build`, output `apps/web/dist` |
| API (Express + Socket.io) | Render, blueprint at repo-root `render.yaml` | build API, start = migrate, then `node apps/api/dist/index.mjs` |
| Database | PostgreSQL (Neon/Render/Railway) | migrations only, see below |
| Public web (SEO/OG + landing) | any Node host, `node apps/public-web/server.mjs` | env in `apps/public-web/.env.example` |

Alternatives kept in-repo but NOT canonical: Railway (`apps/api/railway.toml`,
`apps/web/railway.toml`, web start is `node serve-dist.mjs`, which honors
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
  (recorded, not executed, push already created that schema), then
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
  Never put push in a build/start command, it diffs and can drop live
  objects with no review and no migration record.
- `database/schema_sync.sql` (regenerate: `pnpm project:snapshot`) is an
  emergency additive sync for manual use in a SQL editor. It is not the
  deploy path and does not replace migrations.

### Migration order for the December 2026 fix pass

Run in this order (the migrate script does it for you):

1. `0049_ad_campaigns`, ad campaigns/events tables.
2. `0050_notification_system_actor`, nullable notification actor.
3. `0051_notification_prefs_column`, notification prefs column.
4. `0052_like_reaction_type`, reaction types. **Required before/with the
   API deploy that reads it.**
5. `0053_spark_background`, Spark backgrounds. Same requirement.
6. `0054_schema_repair_baseline`, idempotent completion of the whole
   schema (37 tables + columns previously created only by push), incl.
   `ai_network_state`. No-op where objects already exist; never drops data.
7. `0055_money_columns_numeric`, money columns `real` → `numeric(14,2)`
   (exact cents; idempotent, rounds stored floats to the nearest cent).
8. `0056_users_is_ai`, `users.is_ai` + backfill from the reserved
   `@ai-agents.invalid` AI email domain.
9. `0057_drop_challenges_collections`, **non-destructive no-op**.
   Challenges/Collections were removed as code/routes/nav only; their
   tables and existing data are deliberately left untouched in the
   database. No migration in this set drops tables or deletes data.
10. `0058_money_workspace_payments`, commission/earnings/withdrawal/
    project-draft columns and tables (additive, idempotent).

Also journaled in this pass (previously missing from the journal, so the
migrator never ran them): `0006`, `0018`, `0021`, `0036`. On a database
already past them they are baselined/skipped and `0054` covers their schema
effects; on a fresh database they run in order.

Later migrations continue the same rule: `0063` trust-score visibility,
`0064` trust-score history, `0065` trust-score redesign, `0066` CV
profiles, `0067` support-ticket assignment, `0068` messaging,
`0069` notification aggregation (`group_actor_ids` + dedupe/cursor
indexes), `0070` surfaces, `0071` workspace list indexes, `0072`
settings, `0073` admin boost flag + audit indexes, `0078` post
full-text search vector + GIN index (generated column; search reads it,
so this migration must land with or before the API build that uses it,
the start command's migrate-then-start order guarantees that), all
idempotent, all executed automatically from `0047` onward on the next
deploy, in journal order. A second deploy runs nothing again.

Verify coverage any time (no database needed):

```sh
pnpm --filter @workspace/db db:check-migrations
```

## First deploy

1. Provision PostgreSQL; set env vars (see `apps/api/.env.example`,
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

- **Flutterwave allows ONE webhook URL per account** (dashboard
  Settings → Webhooks). Register exactly:
  `POST ${API_URL}/api/payments/webhook`
  It routes by tx_ref prefix to Workspace-service (`QH-SVC-`), Boost
  (`qh-boost-`) and Create-Ad (`qh-ad-`) fulfilment. The older
  `/api/boost/webhook` and `/api/ads/flutterwave/webhook` routes still
  work if pointed at directly, but registering one of those instead
  silently starves the other flows of webhooks. Secret hash in the
  dashboard = `FLW_WEBHOOK_SECRET` (a value you invent; Flutterwave
  sends it back verbatim as the `verif-hash` header). Enable webhook
  retries in the dashboard.
- **Stripe signing secrets are per endpoint and per mode.** Register
  three endpoints, events `checkout.session.completed` (and
  `checkout.session.async_payment_succeeded` + `payment_intent.succeeded`
  on the Workspace one):
  `POST ${API_URL}/api/boost/stripe/webhook` → its secret goes in
  `STRIPE_BOOST_WEBHOOK_SECRET`;
  `POST ${API_URL}/api/ads/stripe/webhook` → its secret goes in
  `STRIPE_ADS_WEBHOOK_SECRET`;
  `POST ${API_URL}/api/payments/stripe/webhook` (Workspace services) →
  its secret goes in `STRIPE_WORKSPACE_WEBHOOK_SECRET`.
  `STRIPE_WEBHOOK_SECRET` is only a single-endpoint fallback (e.g. the
  secret `stripe listen` prints for local testing). Raw-body signature
  verification is already wired; a wrong-endpoint secret fails every
  event with HTTP 400 in the Stripe dashboard delivery log.
- Ad/boost/service payment verification also runs on buyer return;
  webhooks are the backstop for buyers who never return, so configure
  them, do not rely on the return page alone. Every fulfilment path is
  idempotent: duplicate webhook deliveries and return-page verification
  racing each other fulfil exactly once, and a second distinct payment
  for an already-paid item becomes a recorded refund credit owed, never
  silently kept. If a route moves, update this file in the same change.

## Payments go-live checklist (Emmanuel, dashboard steps)

Do this in **test mode first**, end to end, before any live key touches
the API host. Nothing here needs a card or real money in test mode.

### Flutterwave (Boost, Create Ad, Workspace services)
1. dashboard.flutterwave.com → toggle **Test mode** (top of dashboard).
2. Settings → API Keys: copy the test Public Key (`FLWPUBK_TEST-…`),
   Secret Key (`FLWSECK_TEST-…`) and Encryption Key.
3. Settings → Webhooks: URL `${API_URL}/api/payments/webhook`, invent a
   long random Secret Hash, tick the charge events, enable retries, save.
4. On the Render API service (Environment), set exactly:
   `FLW_PUBLIC_KEY`, `FLW_SECRET_KEY`, `FLW_ENCRYPTION_KEY` from step 2,
   `FLW_WEBHOOK_SECRET` = the secret hash from step 3,
   `APP_URL=https://quillhive.pages.dev`, and `API_URL` = the public API
   origin. Redeploy/restart the API. Aliases `FLUTTERWAVE_PUBLIC_KEY`,
   `FLUTTERWAVE_SECRET_KEY`, `FLUTTERWAVE_ENCRYPTION_KEY` are accepted,
   but the `FLW_` name wins when both are set, so do not leave stale
   aliases behind. Adding only the three dashboard API keys is not
   enough: without `FLW_WEBHOOK_SECRET` checkout stays disabled.
5. As admin, open Admin, Monitoring, Payments (or
   `GET ${API_URL}/api/health/payments`): expect
   `flutterwave.checkout_ready: true`, `mode: "test"`,
   `webhook_hash_set: true`, and no blocking entries in
   `flutterwave.problems`. That section names the exact missing or
   wrong variable (test/live mismatch, swapped keys, shadowed alias,
   APP_URL/API_URL problems) using names and key prefixes only, never
   values. The Promotions payment status card shows the same problems.
   Never paste key values into chat.
6. Test purchase: Boost one of your own posts, pay with Flutterwave's
   test card (dashboard → Developers/Test cards lists current numbers),
   and confirm: boost goes live, dashboard → Webhooks shows a 200
   delivery, and paying again for the same boost does not double-extend
   it. Repeat once for a Create Ad campaign (needs `ads_enabled` on).
   Workspace service checkout additionally needs
   `creator_income_enabled` ON, leave it OFF until earnings launch;
   with it off, service checkout is refused server-side while Boost/Ads
   (platform revenue) keep working. Buyers choose the provider at
   checkout: Flutterwave for Nigeria/Africa currencies (NGN, GHS, KES,
   ZAR, UGX, TZS, RWF) and USD/GBP/EUR; Stripe for international cards
   on USD/GBP/EUR-priced services only. Amounts are never converted
   between currencies. A provider whose keys/webhook are not configured
   is disabled in the UI and refused by the API, no dead buttons.
7. Go live: repeat steps 2–5 with **live** keys (no `_TEST` in them).
   The webhook URL and secret hash stay the same. Re-check
   `/api/health/payments` shows `mode: "live"` before announcing.

### Stripe (Boost, Create Ad + Workspace service card payments)
1. dashboard.stripe.com → toggle **Test mode** (or a Sandbox).
2. Developers → API keys: copy `pk_test_…` and `sk_test_…`.
3. Workbench → Webhooks → Add endpoint:
   `${API_URL}/api/boost/stripe/webhook`, event
   `checkout.session.completed`; reveal its signing secret.
   Add a second endpoint `${API_URL}/api/ads/stripe/webhook`, same
   event; reveal ITS secret (different value, that is expected).
   Add a third endpoint `${API_URL}/api/payments/stripe/webhook`
   (Workspace services), events `checkout.session.completed`,
   `checkout.session.async_payment_succeeded` and
   `payment_intent.succeeded`; reveal ITS secret.
4. API host env (names only here, values go in the host dashboard,
   never in chat): `STRIPE_PUBLISHABLE_KEY`, `STRIPE_SECRET_KEY`,
   `STRIPE_BOOST_WEBHOOK_SECRET`, `STRIPE_ADS_WEBHOOK_SECRET`,
   `STRIPE_WORKSPACE_WEBHOOK_SECRET`. Redeploy/restart.
5. `GET ${API_URL}/api/health/payments`: expect `stripe.configured:
   true`, `stripe.flows: {boost, ads, workspace}` all true, `mode:
   "test"`, `per_endpoint_secrets_set: true`.
6. Test purchases (test mode only, no real money): Boost → Pay with
   Card → Stripe's generic test card `4242 4242 4242 4242`, any future
   date/CVC. Confirm the boost goes live. Repeat once for a Create Ad
   campaign, and once for a USD/GBP/EUR Workspace service (needs
   `creator_income_enabled` ON; buy a service from a second account,
   choose Stripe, confirm the commission becomes accepted and the
   creator's earnings show as pending, not paid out). Confirm ALL
   THREE webhook endpoints show successful deliveries for their own
   events (a 400 "Invalid Stripe webhook signature" means secrets are
   swapped or one generic secret was reused). Re-deliver one Workspace
   event from the dashboard: it must return 200 and must not create a
   second earnings row.
7. Go live: switch the dashboard to live mode, repeat steps 2–5 with
   `pk_live_`/`sk_live_` and the live endpoints' secrets (live endpoints
   must be created separately; test secrets never verify live events).

### Refunds and payouts (honest current state)
There is no automated gateway refund call yet, for either provider.
When a paid boost/ad cannot deliver, an admin ends one early, a paid
Workspace commission is cancelled before completion, or a buyer pays
twice for one service, the system records a **refund credit owed** and
notifies the buyer. To settle: refund in the Flutterwave/Stripe
dashboard (Payments → the transaction → Refund), then mark it paid in
QuillHive Admin → Revenue (Boost, Ad and Workspace-service refund
buttons), which notifies the buyer and closes the credit. Never mark
paid before the dashboard refund actually succeeds.

Creator payouts are likewise manual for BOTH providers: there is no
Stripe Connect account onboarding and no Flutterwave payout automation.
Released earnings sit in the creator's QuillHive balance; a withdrawal
request reserves them, an admin pays out-of-band, then marks it paid.
Do not promise creators automatic bank payouts.

## Email

One send path for all mail (auth, notifications, digests, support):
`RESEND_API_KEY` if set, otherwise SMTP (`SMTP_HOST`/`SMTP_USER`/
`SMTP_PASS`, all three), otherwise sends report "not configured",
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
- Deliverability (needs a domain you own, impossible on pages.dev):
  publish SPF (`v=spf1 include:<provider> -all`), the provider's DKIM
  CNAME/TXT records, and DMARC at `_dmarc` starting
  `v=DMARC1; p=none; rua=mailto:<monitored mailbox>`; move to
  `p=quarantine` then `p=reject` once reports are clean. The From
  domain must align with SPF/DKIM or mail lands in spam.
- `SUPPORT_REPLY_TO` (optional): monitored mailbox used as Reply-To on
  support replies. Without it, support mail honestly directs people to
  the /contact form instead of promising replies to a no-reply sender.
- Unsubscribe links in digest/nurture mail point at
  `APP_URL/api/email/unsubscribe`; the Pages Function in
  `apps/web/functions/api/email/unsubscribe.ts` proxies them to the API
  (set `API_URL` on the Pages project if the API host changes).

## Public web / SEO (Library indexing)

- Public Library entries (public + approved only), public posts and
  public profiles are prerendered for crawlers by Cloudflare Pages
  Functions in `apps/web/functions/` (title/meta/canonical/OG/JSON-LD +
  readable article text, no login). Private/unapproved items render a
  noindex shell. Set `API_URL` on the Pages project to the API origin
  when it moves off the default host.
- `sitemap.xml` is served by a Pages Function proxying the API sitemap
  (posts/profiles/library topics), falling back to the static asset.
  `robots.txt` is static in `apps/web/public/`.
- Canonical domain: `APP_URL` (API) drives sitemap/email/canonical
  URLs; Pages Functions derive canonicals from the request origin, so
  a custom domain works once DNS + `APP_URL` + the static
  `index.html`/`robots.txt`/`sitemap.xml` URLs are updated together.
- Passkeys and authenticator (TOTP): passkeys also need the
  `passkey_enabled` feature flag on (super admin, Admin feature flags).
  The passkey RP ID is derived from `APP_URL` unless `PASSKEY_RP_ID` is
  set; it must be the site hostname or a parent domain of it (for
  `https://quillhive.pages.dev` that is `quillhive.pages.dev`, never
  `pages.dev`). Extra serving origins (www plus apex, preview hosts) go
  in `PASSKEY_ALLOWED_ORIGINS`, comma separated. Changing the RP ID
  orphans existing passkeys, users re-add them. TOTP secrets are
  encrypted with `TOTP_ENCRYPTION_KEY` if set, else a key derived from
  `JWT_SECRET`, so set the dedicated key before rotating `JWT_SECRET`
  or existing authenticator secrets become unreadable (recovery codes
  still work). Admin, Monitoring, "Passkeys and authenticator" shows
  the effective domain, allowed origins, flag state and key source with
  plain-word problems; check there first when either feature fails.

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
the Cloudflare Pages build env (embedded at build time, rebuild after
setting). Without a DSN, Sentry is disabled and behavior is unchanged.

## Services / ports (local)

| Service | Port | Command |
|---|---|---|
| API | 9000 | `pnpm --filter @workspace/api-server dev` (migrates, builds, starts) |
| Web | 5173 | `pnpm --filter @workspace/quillhive dev` |
| Public web | 3001 | `node apps/public-web/server.mjs` |

## Deploy verification checklist (every production deploy)

Run in order; stop and roll back (below) at the first failure instead of
debugging on the live host.

1. **Config current**: root `render.yaml` is the only Render blueprint
   (`apps/api/render.yaml` is a safe pointer, never `db:push`);
   `apps/api/railway.toml` / `apps/web/railway.toml` assume Railway Root
   Directory = repository root; web is Cloudflare Pages (build
   `pnpm --filter @workspace/quillhive build`, output `apps/web/dist`,
   `_redirects` SPA fallback + `_headers` cache policy ship in `dist/`).
2. **Env vars present by name** (values only in host dashboards, never in
   chat): API required `DATABASE_URL` (Neon pooled `-pooler` string),
   `JWT_SECRET` (≥32 chars), `APP_URL=https://quillhive.pages.dev`;
   uploads Cloudinary trio or `UPLOADS_DIR`; payments per the go-live
   checklist above; email Resend or SMTP trio; optional Sentry/Upstash/
   VAPID/AI-network per `apps/api/.env.example`. Pages build env:
   `VITE_API_URL` = API origin (rebuild Pages after any change, Vite
   embeds it at build time).
3. **Migrations**: start command runs `db:migrate` before the API
   listens; deploy logs must show the plan (baseline `0000`–`0046`
   recorded-not-executed on the existing database, `0047` onward
   executed once in journal order) and `Migrations up to date.` A
   second deploy must print `Nothing to execute.` Before the first
   deploy carrying new migrations, take a Neon branch snapshot.
4. **Health**: `GET /api/healthz` → 200 `{"status":"ok"}` (shallow, no
   DB). As admin: `GET /api/health` → database ok; `/api/health/cdn`,
   `/api/health/email`, `/api/health/payments` → configured as intended
   (payments must show the expected test/live mode).
5. **Smoke tests** (phone-sized viewport counts): home feed loads;
   search returns results; open a profile; open Library; sign in;
   create a post; upload a profile picture; admin → feature flags show
   `creator_income_enabled` OFF (earnings stay off until launch) and
   Boost/Ads flags in their intended states; Boost modal opens and
   shows only configured gateways. Do not complete a real-money purchase
   as a smoke test, test mode covers that path.
6. **Webhooks**: provider dashboards show the last delivery as 200
   (Flutterwave: the single `/api/payments/webhook`; Stripe: both
   endpoints). A 400 signature failure means swapped/wrong-mode secrets.
7. **Rollback**: redeploy the previous commit on the host (Render/Railway
   deploy history, or Pages → previous deployment → rollback).
   Migrations are additive/idempotent and are NOT rolled back, old code
   ignores new columns/indexes (e.g. `posts.search_vector`); never
   hand-edit production schema or drop columns to roll back. If env vars
   changed, restore the previous values in the same step. Re-run steps
   4–5 after rollback. Data written by the bad deploy (posts, payments)
   stays; payment rows are reconciled via refund credits, not deletion.

## Resilience runbook (free tier)

### Health endpoints
- `GET /api/healthz`, shallow probe for uptime monitors and host health
  checks. Touches no database/Redis, so monitoring cannot burn Neon
  compute hours or Upstash commands. Returns 503 `draining` during
  graceful shutdown (SIGTERM). The process only listens after migrations
  and DB verification, so "up" implies a healthy deploy.
- `GET /api/health`, deep check, admin-only, cached 30s: DB ping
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
   `VITE_SENTRY_ENVIRONMENT=production`, then rebuild Pages (VITE_*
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
   host's dashboard, `DATABASE_URL` and `JWT_SECRET` must be identical).
   Never paste values into chat/tickets. Leave `PORT` to the host;
   leave `API_URL` unset until the new public URL exists, then set it.
3. Point Cloudflare Pages `VITE_API_URL` at the new API URL and redeploy
   Pages. Update the Flutterwave webhook URL (the single `/api/payments/webhook`) and both Stripe endpoint URLs to the new origin; Stripe secrets change only if new endpoints are created.
4. Verify in order: `/api/healthz` 200 → migration logs clean → login →
   create post → profile-picture upload → admin toggles (earnings OFF).
5. Rollback: redeploy the previous commit on the host (migrations are
   additive/idempotent; never hand-edit production schema to roll back).
