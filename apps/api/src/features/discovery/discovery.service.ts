import { db } from "@workspace/db";
import { postsTable, usersTable, topicsTable, followsTable, userTrustScoresTable } from "@workspace/db/schema";
import { and, desc, eq, ilike, inArray, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { getMutualBlockSet, getMutedByUser } from "../safety/blocks.service";
import { accessiblePostCondition, notArchivedGroupCondition } from "../posts/postVisibility";
import { attachGroupCards } from "../groups/groupCard";
import { peopleDiscoveryCondition, shapeDiscoveredPerson } from "../profiles/peopleDiscovery";
import { calculateRankingScore } from "../posts/ranking.service";
import { fetchActiveBoostMap } from "../boost/activeBoosts";
import { attachTrustBadges, resolveTrustBadges } from "../trust/trustVisibility";

export interface SearchHit<T> {
  type: "post" | "user" | "topic";
  score: number;
  item: T;
}

interface SearchOptions {
  q: string;
  type?: "post" | "user" | "topic" | "all";
  limit?: number;
  offset?: number;
  viewerId?: number | null;
}

/**
 * Full-text-ish search via Postgres `to_tsvector` with a soft fallback to ILIKE.
 * Score = ts_rank for posts; falls back to position match for users/topics.
 */
export async function search(opts: SearchOptions) {
  const q = opts.q.trim();
  if (q.length < 2) return { posts: [], users: [], topics: [] };
  const limit = Math.min(50, Math.max(1, opts.limit ?? 20));
  const offset = Math.min(500, Math.max(0, opts.offset ?? 0));
  const wantAll = !opts.type || opts.type === "all";
  const viewerId = opts.viewerId ?? null;
  const [blocked, muted] = viewerId
    ? await Promise.all([getMutualBlockSet(viewerId), getMutedByUser(viewerId)])
    : [new Set<number>(), [] as number[]];
  const hiddenAuthorIds = [...new Set([...blocked, ...muted])];

  const tsQuery = sql<string>`plainto_tsquery('english', ${q})`;

  // Weighted tsvector maintained by Postgres (migration 0078:
  // posts.search_vector, GIN-indexed). Computing to_tsvector over full
  // content here, per row per query, made search ~400x slower than feed.
  const rankSql = sql<number>`ts_rank(posts.search_vector, ${tsQuery})`;
  const postsP = wantAll || opts.type === "post"
    ? db
        .select({
          id: postsTable.id,
          title: postsTable.title,
          excerpt: postsTable.excerpt,
          content: postsTable.content,
          authorId: postsTable.authorId,
          groupId: postsTable.groupId,
          createdAt: postsTable.createdAt,
          imageUrl: postsTable.imageUrl,
          isSponsored: postsTable.isSponsored,
          sponsorName: postsTable.sponsorName,
          score: rankSql,
        })
        .from(postsTable)
        .where(and(
          // Global search obeys the same accessible-post gate as every
          // other surface, plus distribution limits: no private,
          // followers-only, group-private, archived, expired,
          // moderation-hidden, future-scheduled or banned-author posts,
          // and nothing from blocked/muted authors.
          accessiblePostCondition(viewerId),
          notArchivedGroupCondition(),
          eq(postsTable.isPublished, true),
          eq(postsTable.distributionLimited, false),
          isNull(postsTable.moderationHiddenAt),
          or(isNull(postsTable.scheduledAt), lte(postsTable.scheduledAt, new Date())),
          ...(hiddenAuthorIds.length > 0 ? [notInArray(postsTable.authorId, hiddenAuthorIds)] : []),
          or(
            sql`posts.search_vector @@ ${tsQuery}`,
            ilike(postsTable.title, `%${q}%`),
          )!,
        ))
        .orderBy(desc(rankSql), desc(postsTable.createdAt))
        .limit((limit + offset) * 5)
    : Promise.resolve([] as any[]);

  const followerCountSql = sql<number>`(SELECT COUNT(*)::int FROM ${followsTable} WHERE ${followsTable.followingId} = ${usersTable.id})`.as("follower_count");
  const usersP = wantAll || opts.type === "user"
    ? db
        .select({
          id: usersTable.id, username: usersTable.username, displayName: usersTable.displayName,
          avatarUrl: usersTable.avatarUrl, bio: usersTable.bio, headline: usersTable.headline,
          isAi: usersTable.isAi, followers: followerCountSql,
          email: usersTable.email, showEmail: usersTable.showEmail,
          location: usersTable.location, country: usersTable.country, showLocation: usersTable.showLocation,
        })
        .from(usersTable)
        .where(
          and(
            peopleDiscoveryCondition(viewerId, blocked),
            or(ilike(usersTable.displayName, `%${q}%`), ilike(usersTable.username, `%${q}%`), ilike(usersTable.bio, `%${q}%`)),
          ),
        )
        .orderBy(desc(followerCountSql))
        .limit(limit + 1).offset(offset)
    : Promise.resolve([] as any[]);

  const topicsP = wantAll || opts.type === "topic"
    ? db
        .select({ id: topicsTable.id, name: topicsTable.name, slug: topicsTable.slug, postCount: topicsTable.postCount })
        .from(topicsTable)
        .where(or(ilike(topicsTable.name, `%${q}%`), ilike(topicsTable.slug, `%${q}%`)))
        .orderBy(desc(topicsTable.postCount))
        .limit(limit + 1).offset(offset)
    : Promise.resolve([] as any[]);

  const [postsRes, rawUsers, topics] = await Promise.all([postsP, usersP, topicsP]);
  const users = (rawUsers as any[]).map((user) => shapeDiscoveredPerson(user, viewerId));
  const searchRows = (postsRes as any[]).filter((p: any) => !blocked.has(p.authorId));
  const authorIds: number[] = Array.from(new Set<number>(searchRows.map((p: any) => Number(p.authorId))));
  const postIds: number[] = searchRows.map((p: any) => Number(p.id));
  const now = new Date();
  const [authors, trustScores, activeBoosts] = postIds.length > 0
    ? await Promise.all([
        db.select({
          id: usersTable.id,
          username: usersTable.username,
          displayName: usersTable.displayName,
          avatarUrl: usersTable.avatarUrl,
          isOfficialAccount: usersTable.isOfficialAccount,
          isAi: usersTable.isAi,
          role: usersTable.role,
          reachMultiplier: usersTable.reachMultiplier,
        })
          .from(usersTable).where(inArray(usersTable.id, authorIds)),
        db.select({ userId: userTrustScoresTable.userId, uti: userTrustScoresTable.uti, visibilityMultiplier: userTrustScoresTable.visibilityMultiplier, tier: userTrustScoresTable.tier, creatorLevel: userTrustScoresTable.creatorLevel })
          .from(userTrustScoresTable).where(inArray(userTrustScoresTable.userId, authorIds)),
        fetchActiveBoostMap(postIds, now),
      ])
    : [[], [], new Map()];
  const authorMap = new Map((authors as any[]).map((a) => [a.id, a]));
  const trustMap = new Map((trustScores as any[]).map((t) => [t.userId, t]));
  // Disclosure follows each author's trust visibility/display settings;
  // the raw trust rows above remain ranking inputs only.
  const authorBadges = await resolveTrustBadges(opts.viewerId ?? null, authorIds);
  const boostMap = activeBoosts as Map<number, any>;
  const posts = searchRows
    .map((p: any) => {
      const author = authorMap.get(Number(p.authorId));
      const trust = trustMap.get(Number(p.authorId));
      const content = typeof p.content === "string" ? p.content : "";
      return {
        ...p,
        content: content.length > 600 ? `${content.slice(0, 600).trimEnd()}…` : content,
        contentTruncated: content.length > 600,
        isAi: author?.isAi === true,
        authorIsAi: author?.isAi === true,
        author: author ? {
          id: author.id,
          username: author.username,
          displayName: author.displayName,
          avatarUrl: author.avatarUrl,
          isAi: author.isAi === true,
        } : {
          id: Number(p.authorId),
          username: "unknown",
          displayName: "Unknown user",
          avatarUrl: null,
          isAi: false,
        },
        authorIsOfficial: author?.isOfficialAccount ?? false,
        authorIsSuperUser: author?.role === "super_admin",
        authorTrustTier: authorBadges.get(Number(p.authorId))?.tier ?? null,
        authorCreatorLevel: authorBadges.get(Number(p.authorId))?.creatorLevel ?? null,
        authorTrustScore: authorBadges.get(Number(p.authorId))?.uti ?? null,
        authorTrustBadge: authorBadges.get(Number(p.authorId)) ?? null,
        score: calculateRankingScore({
          relevanceScore: Number(p.score ?? 0),
          ageHours: (now.getTime() - new Date(p.createdAt).getTime()) / 3_600_000,
          authorTrustScore: trust?.uti,
          visibilityMultiplier: trust?.visibilityMultiplier,
          authorReachMultiplier: author?.reachMultiplier,
          author: { isOfficialAccount: author?.isOfficialAccount, role: author?.role, tier: trust?.tier, creatorLevel: trust?.creatorLevel },
          post: p,
          isOfficialPost: p.isOfficialPost,
          activeBoost: boostMap.get(Number(p.id)),
        }),
      };
    })
    .sort((a: any, b: any) => b.score - a.score)
    .slice(offset, offset + limit + 1);

  return {
    posts: await attachGroupCards(posts.slice(0, limit), viewerId),
    users: await attachTrustBadges((users as any[]).slice(0, limit), opts.viewerId ?? null),
    topics: (topics as any[]).slice(0, limit),
    hasMore: {
      posts: posts.length > limit,
      users: (users as any[]).length > limit,
      topics: (topics as any[]).length > limit,
    },
    offset,
    limit,
  };
}
