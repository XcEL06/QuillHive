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
            AND visibility_group.type <> 'secret'
        )
      )`
    : sql`(
        ${postsTable.groupId} IS NULL OR EXISTS (
          SELECT 1 FROM groups visibility_group
          WHERE visibility_group.id = ${postsTable.groupId}
            AND visibility_group.is_deleted = false
            AND (
              (visibility_group.privacy <> 'private' AND visibility_group.type <> 'secret') OR EXISTS (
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
          AND audience_author.deactivated_at IS NULL
          AND audience_author.show_posts_to_everyone = true
      )`
    : sql`EXISTS (
        SELECT 1 FROM users audience_author
        WHERE audience_author.id = ${postsTable.authorId}
          AND (
            audience_author.id = ${viewerId}
            OR (
              audience_author.profile_visibility = 'public'
              AND audience_author.deactivated_at IS NULL
              AND audience_author.show_posts_to_everyone = true
            )
            OR (
              audience_author.profile_visibility <> 'private'
              AND audience_author.deactivated_at IS NULL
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
 * Distribution surfaces (feed/search/explore/trending/profile) never
 * carry posts from an archived or deleted group. Direct/member reads
 * inside the group keep working, so this is deliberately NOT part of
 * postVisibilityCondition/accessiblePostCondition.
 */
export function notArchivedGroupCondition() {
  return sql`(
    ${postsTable.groupId} IS NULL OR EXISTS (
      SELECT 1 FROM groups distribution_group
      WHERE distribution_group.id = ${postsTable.groupId}
        AND distribution_group.is_deleted = false
        AND distribution_group.is_archived = false
    )
  )`;
}

/**
 * The full main-read-path condition for a viewer: published (or own
 * draft), not deleted/archived, not expired, and audience-visible.
 * Quote rendering and any surface embedding another post must use this
 * so non-visible content never leaks through a visible wrapper post.
 */
/**
 * The post's author is a live account (not banned, not deleted). The
 * author themselves is exempt so account-standing enforcement stays
 * with the write-path restriction middleware, not read gates.
 */
export function authorStandingCondition(viewerId: number | null) {
  return sql`EXISTS (
    SELECT 1 FROM users standing_author
    WHERE standing_author.id = ${postsTable.authorId}
      AND (
        (standing_author.is_banned = false AND standing_author.is_deleted = false)
        ${viewerId != null ? sql`OR standing_author.id = ${viewerId}` : sql``}
      )
  )`;
}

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
    authorStandingCondition(viewerId),
  )!;
}

/**
 * Gate for acting on a post (like, comment, save, poll vote): the post
 * must be accessible to the viewer AND actually published (an own draft
 * is readable but not interactable) and not moderation-hidden.
 * Distribution-limited posts stay interactable via direct access; only
 * distribution surfaces exclude them.
 */
export function interactablePostCondition(viewerId: number | null) {
  return and(
    accessiblePostCondition(viewerId),
    eq(postsTable.isPublished, true),
    isNull(postsTable.moderationHiddenAt),
  )!;
}

/**
 * Canonical saved-posts condition, shared by every saved surface so
 * counts and rows can never disagree: accessible to the viewer and
 * published (a post unpublished/archived/expired/made private after
 * saving drops out of the list and its total together).
 */
export function savedPostCondition(viewerId: number) {
  return and(
    accessiblePostCondition(viewerId),
    eq(postsTable.isPublished, true),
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
    notArchivedGroupCondition(),
    sql`EXISTS (
      SELECT 1 FROM users public_author
      WHERE public_author.id = ${postsTable.authorId}
        AND public_author.is_banned = false
        AND public_author.is_deleted = false
    )`,
  )!;
}
