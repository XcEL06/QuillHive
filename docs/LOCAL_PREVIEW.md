# QuillHive local preview (the straightforward way)

Run the real logged-in app locally, like a Replit preview: API on
`:9000`, web on `:5173` (Vite proxies `/api` to the API). Free, local
only — nothing here touches production.

## 1. Install (once)

```bash
pnpm install
```

## 2. Local database (once)

Use any local Postgres, or a throwaway free Neon **branch** (never the
production database):

```bash
createdb quillhive_preview
```

## 3. Environment

Copy `apps/api/.env.example` to `apps/api/.env` and set only:

```bash
NODE_ENV=development
PORT=9000
DATABASE_URL=postgresql://localhost/quillhive_preview
JWT_SECRET=any-long-random-local-string
APP_URL=http://localhost:5173
```

Everything else (payments, email, Cloudinary, AI) is optional locally;
features without keys degrade/disable honestly.

## 4. Migrate + demo data (optional but recommended)

```bash
export DATABASE_URL=postgresql://localhost/quillhive_preview
pnpm --filter @workspace/db db:migrate
pnpm --filter @workspace/db exec node scripts/seed-demo.mjs
```

Demo seed is clearly labelled sample data (posts, a group, signups
across countries/days so the admin dashboard has shape). It refuses
production and non-local databases. Local logins:
`demo_admin` / `demo_writer`, password `demo1234`.

## 5. Run (two terminals)

```bash
# Terminal 1 — API (migrates, builds, starts on :9000)
cd apps/api && set -a && . ./.env && set +a && pnpm dev

# Terminal 2 — Web (http://localhost:5173)
pnpm --filter @workspace/quillhive dev
```

Open http://localhost:5173, sign in as `demo_admin`, and use
`/admin` for the standard dashboard (signups by country/time, queues,
revenue, retention). Hot reload is on for web; restart Terminal 1
after API changes.

## Notes

- Production is separate: deploys run migrations automatically
  (0047 onward, once) — see `DEPLOY.md`. Never run the demo seed
  against production; it will refuse.
- Country analytics come from the edge geo header in production
  (`cf-ipcountry`); locally, demo seed countries fill the chart.
