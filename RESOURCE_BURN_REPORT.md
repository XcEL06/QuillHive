# QuillHive resource-burn audit + fix (2026-12-23)

Ready to push: 35 files, local commits 8b699e3 + round-2 (see git log) in ~/workspace/quillhive-resource-fix
(baseline = admin-fix tree ≈ main f8d5b55 + ci.yml; the 39 dead files deleted in
cf353e3 are still present in this tree but untouched — push only the 23 changed
files). NOT pushed: awaiting Emmanuel present to approve the GitHub card.

## Root causes of the 5 GB burn, ranked
0. AI-network state blob: whole store (160 agents, unbounded published[]
   full texts + approvals[]) rewritten to the DB on nearly every action,
   several hundred times/day, growing ~0.4KB/item forever — est.
   500MB-2.5GB/day Render->DB egress as it grows. Prime suspect.
   Plus retry storm (failed sessions re-ran every minute, LLM draft
   generated before cap check), ~3,748 Google News RSS fetches/day
   (duplicated per category, uncached), emails to 160 fake
   @ai-agents.invalid addresses burning Resend quota, translation
   fall-through to unlimited paid Anthropic after free quota, and
   post_fingerprints ~1 row/word (20-30x storage on writing).
1. Home "new posts" poll: GET /api/feed?since=…&limit=100 every 30 s, only the
   count used, timestamp never advanced → identical full payloads re-downloaded
   forever per open tab (est. 2.4–60 MB/hr/tab as AI posts accumulate).
2. Sparks row: full /api/sparks/active payload every 15 s, no visibility gate
   (est. 2.4–12 MB/hr/tab).
3. Media originals everywhere: server image variants (?w=) and Cloudinary
   transforms existed but the web app never requested them; no lazy loading;
   every feed/Motion video preload="metadata". If Cloudinary env is unset,
   all media bytes also flow through Render.
4. /api/file local serving: whole file read into memory, no HTTP Range →
   video play/seek re-downloaded the entire file; Cloudinary 302 redirects
   had no cache header → every view hit the API.
5. Socket.io infinite reconnects + token refresh on every Unauthorized retry
   (API-down tabs hammered Render + /api/auth/refresh forever).
6. No cache fallback without Redis: public feed hit DB every request.
   Service worker network-first re-downloaded all assets each load; locale
   JSON cache-busted with Date.now() every reload.
7. AI network: 60 s tick queried discussions even when no agent due;
   whole-store snapshot rewritten to DB debounced only 1.5 s.
8. Keep-alive self-ping every 4 min; health checks logged; OG pages uncached;
   expired sessions/tokens/challenges never cleaned (unbounded growth).

Already fine (verified, untouched): gzip compression, global + per-route rate
limits, bounded pagination in most list endpoints, upload size/type/quota
(50 MB, 100 files/500 MB/day), AI tools admin-only + 50/day cap + timeouts,
translate auth + 30/min + cache-first free providers, email send guards,
post-view dedupe, no prod source maps on web, route code-splitting.

## Fixes round 2 (AI/storage/quota)
AI state blob bounded: published trimmed to newest 5,000 (today never
trimmed, stored text capped 500 chars, lifetime totals preserved for
stats), decided approvals capped 1,000, snapshot debounce 30s; session
attempt backoff 30min regardless of outcome; news feed cached per
category URL (halves RSS fetches); email guard skips .invalid/AI
addresses at sendEmail choke point + Resend/SMTP timeouts; daily
Anthropic translation char budget (default 200k, env
TRANSLATE_ANTHROPIC_DAILY_CHARS); fingerprint 1-in-4 deterministic
sampling (short posts unchanged); upload caps by type/category
(profile/group 5MB, support/ad 10MB, image 15MB, audio 25MB, doc 20MB,
video 50MB); messages latest-200 + sender dedupe, comments cap 500 +
author dedupe, conversations cap 200; migration 0062 additive indexes
(post_views, messages, participants, translation_cache, uploaded_files,
profile_views, polls, notifications.post_id, sessions) — coverage check
OK (108 tables, 63 migrations). Runs via db:migrate on deploy.

## Fixes round 1 (no behaviour/toggle changes)
API: count-only feed poll mode (?count=1 → single COUNT, capped 100);
feed/list limit clamped ≤50; sparks/active capped 1000 rows; /api/file
streaming + Range (206/416) + cacheable public redirects; compression skips
Range; pino ignores healthz; OG pages public max-age=300 SWR; keep-alive
4→10 min; in-process cache fallback when Redis absent (bounded 500 entries,
≤256 KB values, pattern invalidation); daily cleanup of expired
sessions/revoked/verification/magic-link/login-challenge rows; AI network
skips discussions query when no agent due, snapshot debounce 1.5 s→15 s.
Web: Home poll count-only + 60 s + visibility gate; Sparks row 60 s +
visibility; StoryViewer owner count 15 s→60 s; mediaThumb() helper
(Cloudinary transform / ?w= variant) used for feed covers (800), attachments
(800), gallery (400), Motion posters (800), all avatars (400, central);
loading=lazy/decoding=async; video/audio preload="none"; socket reconnects
capped 20, delay max 60 s, refresh once per episode; feature-flag staleTime
10 s→60 s; notification poll 60 s→5 min (socket push remains); locale
cache-bust removed; SW cache-first for hashed assets + locales, SWR for
images/fonts (cache v5); docx dynamic import (Profile chunk 424 KB→36 KB).

Idle logged-in Home tab: 7 API req/min with two full payloads →
~2 req/min tiny responses, zero when tab hidden.

## Tests
API 416 passed / 2 skipped; web 99 passed (95 + 4 new mediaThumb);
cache-fallback test updated to new behaviour; API + web typecheck clean;
API build OK; web build OK (Profile 36 KB, docx lazy chunk).

## Dashboard actions for Emmanuel (free tier)
1. Set CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET on
   the API host (Render/Railway env) — without these, uploads are local and
   every media byte burns host bandwidth; also local disk is ephemeral.
   Verify GET /api/health/cdn as admin after deploy.
2. Confirm API_URL env: only set it if keep-alive ping is wanted (it prevents
   free-host sleep; on Railway it would burn credit — leave unset there).
3. Optional: MYMEMORY_EMAIL to raise free translation quota.
4. DB provider: enable automated backups if free tier offers; no settings
   change required by this fix. No new env vars required.

## Deliberately NOT changed
- Feed payload still includes full post content (inline "See more" needs it);
  truncating would change UX. Poll/count + caching address the burn.
- AI network activity/published history not capped (stats totals depend on
  it); debounce + due-check cut write/query burn without data loss.
- Notifications/ad_events/messages retention: deleting user history needs
  Emmanuel's explicit retention policy decision.
- Trust Score, earnings toggle default OFF, all admin toggles: untouched.
- Global rate limit stays 300/min/IP (lowering risks real users behind NAT).

## Remaining risks
- If Cloudinary remains unset, media still transits the API host (now with
  Range + variants + immutable caching, but still counted).
- Bots/scrapers: public endpoints are rate-limited + cached; a distributed
  scrape can still burn egress — Cloudflare in front of API would fix, but
  that's a host/DNS decision for Emmanuel.
- In-process cache is single-instance (fine at current scale).
