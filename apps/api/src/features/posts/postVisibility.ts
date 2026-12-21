import { and, eq, isNull, lte, ne, or, sql } from "drizzle-orm";
import { postsTable } from "@workspace/db/schema";
import { visiblePostExpiryCondition } from "./postExpiry";

export type SparkVisibility = "public" | "followers" | "private";

export function postVisibilityCondition(viewerId: number | null, isSuperAdmin = false) {
  if (isSuperAdmin) return sql`TRUE`;

  const visibleToViewer = [eq(postsTable.visibility, "public")];

  if (viewerId !== null) {
    visibleToViewer.push(
      eq(postsTable.authorId, viewerId),
      and(
        eq(postsTable.visibility, "followers"),
        sql`EXISTS (
          SELECT 1 FROM follows
          WHERE follows.follower_id = ${viewerId}
            AND follows.following_id = ${postsTable.authorId}
        )`,
      )!,
    );
  }

  const postTypeVisibility = or(
    ne(postsTable.type, "spark"),
    and(eq(postsTable.type, "spark"), or(...visibleToViewer)!),
  )!;
  const groupVisibility = viewerId === null
    ? sql`(
        ${postsTable.groupId} IS NULL OR EXISTS (
          SELECT 1 FROM groups visibility_group
          WHERE visibility_group.id = ${postsTable.groupId}
            AND visibility_group.is_deleted = false
            AND visibility_group.privacy <> 'private'
        )
      )`
    : sql`(
        ${postsTable.groupId} IS NULL OR EXISTS (
          SELECT 1 FROM groups visibility_group
          WHERE visibility_group.id = ${postsTable.groupId}
            AND visibility_group.is_deleted = false
            AND (
              visibility_group.privacy <> 'private' OR EXISTS (
                SELECT 1 FROM group_members visibility_member
                WHERE visibility_member.group_id = visibility_group.id
                  AND visibility_member.user_id = ${viewerId}
                  AND visibility_member.status IN ('active', 'muted')
              )
            )
        )
      )`;
  const authorAudienceVisibility = viewerId === null
    ? sql`EXISTS (
        SELECT 1 FROM users audience_author
        WHERE audience_author.id = ${postsTable.authorId}
          AND audience_author.profile_visibility = 'public'
          AND audience_author.show_posts_to_everyone = true
      )`
    : sql`EXISTS (
        SELECT 1 FROM users audience_author
        WHERE audience_author.id = ${postsTable.authorId}
          AND (
            audience_author.id = ${viewerId}
            OR (
              audience_author.profile_visibility = 'public'
              AND audience_author.show_posts_to_everyone = true
            )
            OR (
              audience_author.profile_visibility <> 'private'
              AND EXISTS (
                SELECT 1 FROM follows audience_follow
                WHERE audience_follow.follower_id = ${viewerId}
                  AND audience_follow.following_id = audience_author.id
              )
            )
          )
      )`;
  const audienceVisibility = or(sql`${postsTable.groupId} IS NOT NULL`, authorAudienceVisibility)!;
  return and(postTypeVisibility, groupVisibility, audienceVisibility)!;
}
/**
 * The full main-read-path condition for a viewer: published (or own
 * draft), not deleted/archived, not expired, and audience-visible.
 * Quote rendering and any surface embedding another post must use this
 * so non-visible content never leaks through a visible wrapper post.
 */
export function accessiblePostCondition(viewerId: number | null) {
  return and(
    eq(postsTable.isDeleted, false),
    eq(postsTable.isArchived, false),
    or(
      eq(postsTable.isPublished, true),
      viewerId != null ? eq(postsTable.authorId, viewerId) : sql`false`,
    ),
    visiblePostExpiryCondition(),
    postVisibilityCondition(viewerId),
  )!;
}

/**
 * Public-only condition for unauthenticated distribution surfaces (RSS,
 * sitemap, embed/OG, public API, discovery rails). Stricter than the
 * main read path: no drafts, followers/private Sparks, private-group or
 * private-profile posts, distribution-limited or moderation-hidden
 * posts, future-scheduled posts, or posts by banned/deleted authors.
 */
export function publicPostCondition() {
  return and(
    eq(postsTable.isPublished, true),
    eq(postsTable.isDeleted, false),
    eq(postsTable.isArchived, false),
    eq(postsTable.distributionLimited, false),
    isNull(postsTable.moderationHiddenAt),
    or(isNull(postsTable.scheduledAt), lte(postsTable.scheduledAt, new Date())),
    visiblePostExpiryCondition(),
    postVisibilityCondition(null),
    sql`EXISTS (
      SELECT 1 FROM users public_author
      WHERE public_author.id = ${postsTable.authorId}
        AND public_author.is_banned = false
        AND public_author.is_deleted = false
    )`,
  )!;
}
