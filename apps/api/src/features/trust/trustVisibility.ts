import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { getBlockedByUser, getMutualBlockSet } from "../safety/blocks.service";
import {
  shapeTrustBadge,
  trustDisclosure,
  type TrustBadge,
} from "./trustVisibilityPolicy";

export type { TrustBadge } from "./trustVisibilityPolicy";
export {
  TRUST_VISIBILITIES,
  TRUST_DISPLAY_MODES,
  isTrustVisibility,
  isTrustDisplayMode,
  normalizeTrustVisibility,
  normalizeTrustDisplayMode,
} from "./trustVisibilityPolicy";

interface TrustBadgeRow {
  id: number;
  profileVisibility: string;
  trustScoreVisibility: string;
  trustScoreDisplay: string;
  role: string;
  isOfficialAccount: boolean;
  isAi: boolean;
  viewerRole: string | null;
  viewerFollowsTarget: boolean;
  targetFollowsViewer: boolean;
  uti: number | null;
  tier: string | null;
  creatorLevel: string | null;
}

/**
 * Resolve the Trust badge each target may show this viewer, in one SQL
 * round-trip for the whole batch (plus one block lookup). Returns a map
 * targetId -> badge, with null when nothing may be disclosed. Targets
 * that do not exist are absent from the map (treat as null).
 *
 * Use this on EVERY surface returning another user's score/level/tier:
 * profiles, post authors, search/discovery, workspace/jobs, groups,
 * curators, leaderboards. Internal ranking inputs are unaffected.
 */
export async function resolveTrustBadges(
  viewerId: number | null,
  targetIds: Array<number | null | undefined>,
): Promise<Map<number, TrustBadge | null>> {
  const ids = [...new Set(targetIds.filter((id): id is number => Number.isInteger(id) && (id as number) > 0))];
  const result = new Map<number, TrustBadge | null>();
  if (ids.length === 0) return result;

  const [rows, blocked] = await Promise.all([
    db.execute(sql`
      SELECT
        u.id AS "id",
        u.profile_visibility AS "profileVisibility",
        u.trust_score_visibility AS "trustScoreVisibility",
        u.trust_score_display AS "trustScoreDisplay",
        u.role AS "role",
        u.is_official_account AS "isOfficialAccount",
        u.is_ai AS "isAi",
        (SELECT v.role FROM users v WHERE v.id = ${viewerId}) AS "viewerRole",
        EXISTS (
          SELECT 1 FROM follows f
          WHERE f.follower_id = ${viewerId} AND f.following_id = u.id
        ) AS "viewerFollowsTarget",
        EXISTS (
          SELECT 1 FROM follows f
          WHERE f.follower_id = u.id AND f.following_id = ${viewerId}
        ) AS "targetFollowsViewer",
        t.uti AS "uti",
        t.tier AS "tier",
        t.creator_level AS "creatorLevel"
      FROM users u
      LEFT JOIN user_trust_scores t ON t.user_id = u.id
      WHERE u.id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
    `).then((r) => (r as unknown as { rows: TrustBadgeRow[] }).rows),
    viewerId === null
      ? Promise.resolve(new Set<number>())
      : ids.length === 1
        ? // Single target: two cached lookups beat the blockers LIKE scan.
          Promise.all([getBlockedByUser(viewerId), getBlockedByUser(ids[0])]).then(
            ([mine, theirs]) =>
              new Set<number>([
                ...(mine.includes(ids[0]) ? [ids[0]] : []),
                ...(theirs.includes(viewerId) ? [ids[0]] : []),
              ]),
          )
        : getMutualBlockSet(viewerId),
  ]);

  for (const row of rows) {
    const disclosure = trustDisclosure({
      viewerId,
      targetId: row.id,
      viewerRole: row.viewerRole,
      visibility: row.trustScoreVisibility,
      displayMode: row.trustScoreDisplay,
      profileVisibility: row.profileVisibility,
      viewerFollowsTarget: Boolean(row.viewerFollowsTarget),
      targetFollowsViewer: Boolean(row.targetFollowsViewer),
      isBlocked: blocked.has(row.id),
    });
    result.set(
      row.id,
      shapeTrustBadge(
        disclosure,
        { uti: row.uti, creatorLevel: row.creatorLevel, tier: row.tier, isAi: row.isAi === true },
        row.role === "super_admin" || row.isOfficialAccount === true,
      ),
    );
  }
  return result;
}

export async function resolveTrustBadge(
  viewerId: number | null,
  targetId: number,
): Promise<TrustBadge | null> {
  const badges = await resolveTrustBadges(viewerId, [targetId]);
  return badges.get(targetId) ?? null;
}

/**
 * Attach `trustBadge` to a list of user-shaped objects in one batch.
 * Objects without a numeric id get trustBadge: null.
 */
export async function attachTrustBadges<T extends { id?: number | null }>(
  users: T[],
  viewerId: number | null,
): Promise<Array<T & { trustBadge: TrustBadge | null }>> {
  const badges = await resolveTrustBadges(viewerId, users.map((u) => u.id));
  return users.map((user) => ({
    ...user,
    trustBadge: user.id != null ? badges.get(user.id) ?? null : null,
  }));
}
