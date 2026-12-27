import { db } from "@workspace/db";
import { postsTable, savedPostsTable, usersTable } from "@workspace/db/schema";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { enrichPosts } from "../profiles/profile.service";
import { savedPostCondition } from "./postVisibility";
import { stablePostSelection } from "./post.service";

export const SAVED_SORTS = [
  "recently_saved",
  "newest",
  "oldest",
  "most_liked",
  "most_commented",
] as const;
export type SavedSort = (typeof SAVED_SORTS)[number];

export function parseSavedSort(raw: unknown): SavedSort {
  return (SAVED_SORTS as readonly string[]).includes(String(raw))
    ? (raw as SavedSort)
    : "recently_saved";
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * The one saved-posts read, shared by /users/me/saved and the posts
 * controller so the canonical condition, search, type filter, sorts,
 * pagination and savedAt can never drift between surfaces. Rows and
 * total use the identical condition (savedPostCondition).
 */
export async function listSavedPosts(
  viewerId: number,
  options: { page?: number; limit?: number; q?: string; type?: string; sort?: string },
) {
  const page = Math.min(10_000, Math.max(1, Math.floor(options.page ?? 1) || 1));
  const limit = Math.min(50, Math.max(1, Math.floor(options.limit ?? 20) || 20));
  const sort = parseSavedSort(options.sort);
  const q = (options.q ?? "").trim().slice(0, 200);
  const type = (options.type ?? "").trim();
  const pattern = `%${escapeLike(q)}%`;

  const conditions = [
    eq(savedPostsTable.userId, viewerId),
    savedPostCondition(viewerId),
    ...(type && type !== "all" ? [eq(postsTable.type, type)] : []),
    ...(q
      ? [or(
          ilike(postsTable.title, pattern),
          ilike(postsTable.excerpt, pattern),
          ilike(postsTable.content, pattern),
          ilike(usersTable.displayName, pattern),
          ilike(usersTable.username, pattern),
        )!]
      : []),
  ];

  const likeCount = sql<number>`(SELECT count(*)::int FROM likes WHERE likes.post_id = ${postsTable.id})`;
  const commentCount = sql<number>`(SELECT count(*)::int FROM comments WHERE comments.post_id = ${postsTable.id})`;
  const orderBy = {
    recently_saved: desc(savedPostsTable.createdAt),
    newest: desc(postsTable.createdAt),
    oldest: asc(postsTable.createdAt),
    most_liked: desc(likeCount),
    most_commented: desc(commentCount),
  }[sort];

  const [totalRow] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(savedPostsTable)
    .innerJoin(postsTable, eq(savedPostsTable.postId, postsTable.id))
    .innerJoin(usersTable, eq(usersTable.id, postsTable.authorId))
    .where(and(...conditions));
  const total = Number(totalRow?.total ?? 0);

  const savedRows = await db
    .select({ postId: savedPostsTable.postId, savedAt: savedPostsTable.createdAt })
    .from(savedPostsTable)
    .innerJoin(postsTable, eq(savedPostsTable.postId, postsTable.id))
    .innerJoin(usersTable, eq(usersTable.id, postsTable.authorId))
    .where(and(...conditions))
    .orderBy(orderBy, desc(savedPostsTable.createdAt))
    .limit(limit)
    .offset((page - 1) * limit);

  if (savedRows.length === 0) {
    return { posts: [], total, page, limit, hasMore: false, sort };
  }
  const postIds = savedRows.map((row) => row.postId);
  const posts = await db
    .select(stablePostSelection)
    .from(postsTable)
    .where(and(inArray(postsTable.id, postIds), savedPostCondition(viewerId)));
  const enriched = await enrichPosts(posts, viewerId);
  const enrichedById = new Map(enriched.map((post) => [post.id, post]));
  const ordered = savedRows.flatMap((row) => {
    const post = enrichedById.get(row.postId);
    return post ? [{ ...post, savedAt: row.savedAt }] : [];
  });
  return { posts: ordered, total, page, limit, hasMore: page * limit < total, sort };
}
