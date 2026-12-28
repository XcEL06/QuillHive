import { db } from "@workspace/db";
import { postsTable, seriesFollowsTable, seriesTable } from "@workspace/db/schema";
import { and, eq, isNull, ne } from "drizzle-orm";
import { logger } from "../../lib/logger";

/**
 * Notify series followers about a newly published part. Only public,
 * published, non-hidden parts notify (a draft/private part must not
 * leak). Delivery goes through notifyMany, which applies each
 * follower's notification prefs and block/mute state, and the dedupe
 * key makes re-adding/retrying the same part a no-op. Capped fan-out.
 */
export async function notifySeriesFollowers(seriesId: number, postId: number): Promise<{ created: number }> {
  try {
    const [series] = await db.select({ id: seriesTable.id, title: seriesTable.title, userId: seriesTable.userId })
      .from(seriesTable).where(eq(seriesTable.id, seriesId));
    if (!series) return { created: 0 };
    const [post] = await db.select({ id: postsTable.id, title: postsTable.title, authorId: postsTable.authorId })
      .from(postsTable)
      .where(and(
        eq(postsTable.id, postId),
        eq(postsTable.seriesId, seriesId),
        eq(postsTable.isPublished, true),
        eq(postsTable.isDeleted, false),
        eq(postsTable.isArchived, false),
        isNull(postsTable.moderationHiddenAt),
        eq(postsTable.visibility, "public"),
      ));
    if (!post) return { created: 0 };
    const followers = await db.select({ followerId: seriesFollowsTable.followerId })
      .from(seriesFollowsTable)
      .where(and(eq(seriesFollowsTable.seriesId, seriesId), ne(seriesFollowsTable.followerId, post.authorId)))
      .limit(1000);
    if (followers.length === 0) return { created: 0 };
    const { notifyMany } = await import("../notifications/notification.service");
    const sent = await notifyMany({
      userIds: followers.map((f) => f.followerId),
      actorId: post.authorId,
      type: "series_new_part",
      title: "A new part is out",
      message: `A new part of "${series.title}"${post.title ? `: ${post.title}` : ""} is out.`,
      url: `/post/${post.id}`,
      postId: post.id,
      dedupeKey: `series_new_part:${post.id}`,
      dedupeWindowMs: 0,
    });
    return { created: sent.created };
  } catch (err) {
    logger.warn({ err, seriesId, postId }, "series follower notification failed");
    return { created: 0 };
  }
}
