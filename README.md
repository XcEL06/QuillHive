# QuillHive

> "Your quill is your voice. Your hive is where it grows."

**Grow, get discovered, and find real opportunities - for everyone.**

QuillHive is a professional growth and discovery platform
for anyone with something to share - writers, developers,
designers, photographers, musicians, entrepreneurs,
educators, students, and everyone in between.

## What QuillHive offers

- **Trust Score & Creator Level** - your reputation built
  from consistency and genuine engagement, not follower counts
- **Discovery Engine** - get your work in front of the right
  people: readers, collaborators, clients, and employers
- **Workspace** - find freelance work, hire talent, and
  collaborate on projects, all in one place
- **AI Writing Tools** - built-in assistance for every
  kind of content
- **Writing Streaks** - track your consistency and
  celebrate milestones
- **Real-time Everything** - live notifications, message
  delivery, and reader counts
- **Groups** - dedicated spaces to connect with people
  who share your interests
- **Boost Campaigns** - promote your best work to reach a
  wider audience

## Tech Stack

- Frontend: React 19 + Vite + TypeScript
- Backend: Express 5 + Node.js
- Database: PostgreSQL + Drizzle ORM
- Real-time: Socket.io
- Payments: Flutterwave + Stripe
- AI: Anthropic Claude

## Development

```sh
pnpm install
pnpm --filter @workspace/db db:migrate   # migrations, never push in prod
pnpm --filter @workspace/api-server dev  # API on :9000
pnpm --filter @workspace/quillhive dev   # web on :5173
pnpm test                                # migration coverage + API + web tests
pnpm run typecheck                       # libs + apps + scripts
```

See `DEPLOY.md` for the canonical deployment (web on Cloudflare Pages,
API on Render) and `apps/api/.env.example` for every environment variable.

## Cloudflare Pages deployments

After deploying a new web build to Cloudflare Pages, a browser or CDN may still hold an older `index.html` that references JavaScript chunks from the previous build. If a lazy-loaded page fails to load, reload QuillHive; if the error persists, do a hard refresh to fetch the current app shell and chunk references.

## License

Proprietary. See LICENSE file for details.