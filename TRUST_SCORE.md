# Trust Score and Creator Level

QuillHive has one canonical trust measure: **Trust Score (UTI)**, a 0-100 score derived from five earned components (full redesign, 2026-12-27). **Creator Level** is the human-facing label; it requires the score threshold **and** level gates (below). All tunable numbers live in `TRUST_CONFIG` in `apps/api/src/features/trust/trustRedesign.ts`, change the game there (weights must sum to 100).

## Components (points of 100)

- **Verified outcomes (35)**: completed Workspace jobs and delivered commissions with real (non-AI, non-self) counterparties, at most 3 counted per counterparty, saturating curve (scale 4). Completed work counts even while user-earnings features are toggled off. **Creator path**: up to 28 of these 35 points are earnable from quality interactions (eligible deep comments + saves + appreciations; half the cap at 200), so creators are never forced into Workspace jobs. The higher of the two paths counts.
- **Consistency (20)**: showing up over the last 90 days, active weeks (40%, full at 13 weeks = 8 points), consecutive week streak (30%, full at 8 weeks = 6 points), active days (30%, full at 36 days = 6 points), minus spam/duplicate behaviour penalty. Full 20/20 needs about three steady months with no spam.
- **Content quality (20)**: anti-farm CVS/avgCIS (saves, discussion depth, meaningful engagement), evidence-shrunk; self and AI engagement count zero.
- **Community trust (15)**: appreciations, distinct peers (full at 25), skill endorsements (Established+ endorsers count double, full at 15 weighted), group owner/admin/moderator roles, and a clean-record slice.
- **Identity (10)**: verified email (3), profile completeness (3), account age (2, full at 180 days), two-factor authentication (1), onboarding complete (1).

Score = sum of components, minus strike penalty (5 points per active strike severity, capped at 30), minus inactivity decay (below), clamped 0-100. Upward movement of the stored score stays capped at +2/day and +5/week; drops are uncapped.

Platform trust exception: super-admin and official accounts are classified as Luminary with a 100 UTI for trust display and distribution eligibility. Their component values remain based only on recorded activity; this exception does not create views or other engagement events.

There are no neutral defaults. A new account with no activity scores ~0 and starts as `new_voice`. Missing data is not treated as average performance. AI accounts use the same engine on a clearly labelled track (AI marker on the badge); AI engagement never counts toward anyone's score.

## Creator Levels (score AND gates)

| Trust Score | Creator Level | Gates |
| --- | --- | --- |
| 0-29 | New Voice |, |
| 30-54 | Rising Creator | 2 active weeks |
| 55-69 | Established Creator | 8 active weeks + (1 verified outcome OR 25 quality interactions) |
| 70-84 | Featured Creator | 16 active weeks + (3 verified outcomes OR 100 quality interactions) |
| 85-100 | Luminary | 26 active weeks + (10 verified outcomes OR 500 quality interactions) + identity ≥ 6 |

Active weeks are distinct ISO weeks with a post or comment, lifetime. A high score without the gates does not promote: status requires consistency over time.

**Status is maintained, not owned.** After 30 idle days the score decays 1 point per idle week, floored at the current score-band threshold − 5; decay is computed from the raw score on each recompute (lazy, no cron) and never compounds. Moderation strikes drop the score immediately on issue/appeal decision.

Transition: no grace period (pre-launch, only AI users); gain caps prevent the formula switch from minting status, and drops from the new formula are uncapped by design. Component storage is migration 0065 (additive; legacy `cvs`/`bcs`/`cts`/`avg_cis` columns stay updated for older clients).

The legacy database `tier` field remains for compatibility with older feed clients, but new UI and API consumers should use `creatorLevel` and the component breakdown. The owner view (`GET /api/trust/me`, Trust Score page at `/trust`) shows the five components as points-of-max, per-level gate status, and plain-language next actions, plus a plain explanation of how the score is calculated; the profile shows only the visibility-gated score/level badge and a link to `/trust`, and the breakdown remains owner/staff only.
## Visibility and display (owner controls)

Users choose who sees their Trust Score and Creator Level, and how it is
shown. The calculation, ranking inputs, and perks do not change, only
disclosure does. Settings live on `users.trust_score_visibility` /
`users.trust_score_display` (migration 0063, defaults `public` /
`score_level`, preserving previous behaviour) and are edited in
Settings → Privacy, with a live preview.

- **Visibility**: `public` (everyone, including signed-out), `followers`
  (people who follow you), `mutuals` (you follow each other), `private`
  (only you). There is deliberately no "following-only" option: it is
  easily confused with followers-only, and mutuals covers the
  close-circle case.
- **Display**: `score_level` (e.g. "Established Creator 62"),
  `level_only` (level with no number), `hidden` (no badge anywhere).

Enforcement is server-side on every payload that would otherwise expose
another user's score/level/tier, profile, post author, search and
discovery, suggested/recommended users, workspace jobs and applicants,
group members and join requests, post curators, comments, and
`GET /api/trust/:userId`, via `resolveTrustBadges`
(`apps/api/src/features/trust/trustVisibility.ts`) and the pure policy in
`trustVisibilityPolicy.ts`. A withheld score is `null`/absent in the
payload, never UI-hidden data. OG/embed/RSS/sitemap/public-API surfaces
carry no trust fields.

Hard rules: the owner always sees their full score, component breakdown
and level progress; platform staff (moderator/admin/super_admin) always
see it for moderation (group admins do not); blocked users never see
it; a private profile hides it from everyone else and a followers-only
profile limits it to followers; anonymous viewers only see public
badges.

## Anti-farm patch (2026-12-27, quick patch)

Component weights and level thresholds are unchanged; what counts changed:

- **Eligible engagement only**: self-engagement and engagement from AI
  accounts (`users.is_ai`) contribute zero to every component, for human
  and AI authors alike. Each actor counts at most 3 actions per
  engagement type, blunting reciprocal rings.
- **Evidence shrinkage**: ratios count at full strength only with volume.
  One post with no engagement scores ~2 (was 31 Rising); a self-written
  deep comment changes nothing.
- **BCS is evidence-scaled** (active days over 90 days + post count),
  not a free 100; spam/duplicate penalties still apply.
- **CTS peer signal is real** (distinct eligible peers, saturating at
  25) instead of hardcoded 0, so Luminary is reachable in principle,
  an exceptional worked example lands at ~85, but rare.
- **Gain caps**: stored UTI rises at most +2/day and +5/week
  (`trust_score_history`, migration 0064); drops are uncapped. A
  first-ever stored score is capped at 30 so backfill cannot mint
  status. Platform-trusted accounts remain exempt at 100.
- Established+ ranking/spam perks are unchanged but now key off a score
  that must be earned under these rules.

The full redesign above (2026-12-27) supersedes this formula; the
anti-farm rules (eligible engagement only, shrinkage, gain caps) carry
over into it unchanged.
