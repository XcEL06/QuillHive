import { Router, type Request } from "express";
import { db } from "@workspace/db";
import { groupsTable, groupMembersTable, mentionsTable, postsTable, usersTable } from "@workspace/db/schema";
import { and, eq, ilike, inArray, sql } from "drizzle-orm";
import { getSessionUserId } from "../../lib/auth";
import { likePrefixPattern } from "../../lib/likeEscape";
import { notify } from "../notifications/notification.service";
import { dispatchWebhook } from "../distribution/webhooks.service";
import { isBlockedBetween } from "../safety/blocks.service";

export const mentionsRouter = Router();

function getViewerId(req: Request): number | null {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return null;
  return getSessionUserId(auth.slice(7));
}

const MAX_MENTIONS_PER_POST = 20;

function parseMentions(content: string): string[] {
  const regex = /@([a-zA-Z0-9_]{2,30})/g;
  const matches: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(content)) !== null && matches.length < MAX_MENTIONS_PER_POST * 2) {
    matches.push(m[1].toLowerCase());
  }
  return [...new Set(matches)].slice(0, MAX_MENTIONS_PER_POST);
}

export async function processMentions(
  postId: number,
  content: string,
  mentioningUserId: number,
  excludeUserIds: number[] = [],
): Promise<void> {
  const usernames = parseMentions(content);
  if (usernames.length === 0) return;

  // Leak guard: never notify about a post that is not published
  // (pending approval / draft / deleted), and in a private/secret
  // group only notify people who are actually members.
  const [post] = await db.select({
    authorId: postsTable.authorId,
    groupId: postsTable.groupId,
    isPublished: postsTable.isPublished,
    isDeleted: postsTable.isDeleted,
  }).from(postsTable).where(eq(postsTable.id, postId));
  if (!post || !post.isPublished || post.isDeleted) return;

  // One batched lookup instead of a query per mentioned username.
  const mentionedUsers = await db
    .select({ id: usersTable.id, username: usersTable.username })
    .from(usersTable)
    .where(and(
      inArray(sql`lower(${usersTable.username})`, usernames),
      eq(usersTable.isDeleted, false),
      eq(usersTable.isBanned, false),
    ));

  let memberIds: Set<number> | null = null;
  if (post.groupId && mentionedUsers.length > 0) {
    const [group] = await db.select({ privacy: groupsTable.privacy, type: groupsTable.type, creatorId: groupsTable.creatorId })
      .from(groupsTable).where(eq(groupsTable.id, post.groupId));
    if (!group) return;
    if (group.privacy === "private" || group.type === "secret") {
      const members = await db.select({ userId: groupMembersTable.userId }).from(groupMembersTable)
        .where(and(
          eq(groupMembersTable.groupId, post.groupId),
          inArray(groupMembersTable.status, ["active", "muted"]),
          inArray(groupMembersTable.userId, mentionedUsers.map((u) => u.id)),
        ));
      memberIds = new Set(members.map((m) => m.userId));
      memberIds.add(group.creatorId);
    }
  }

  for (const mentioned of mentionedUsers) {
    try {
      if (mentioned.id === mentioningUserId || excludeUserIds.includes(mentioned.id)) continue;
      if (memberIds && !memberIds.has(mentioned.id)) continue;
      if (await isBlockedBetween(mentioningUserId, mentioned.id)) continue;

      const [inserted] = await db.insert(mentionsTable).values({
        postId,
        mentionedUserId: mentioned.id,
        mentioningUserId,
      }).onConflictDoNothing().returning({ id: mentionsTable.id });
      // Already processed (e.g. approval after creation): do not
      // notify twice for the same mention.
      if (!inserted) continue;

      await notify({
        userId: mentioned.id,
        actorId: mentioningUserId,
        type: "mention",
        message: "mentioned you in a post",
        postId,
        url: `/post/${postId}`,
        digestGroup: `mention:${postId}`,
      });
      void dispatchWebhook({
        userId: mentioned.id,
        event: "mention.created",
        data: { postId, mentionedUserId: mentioned.id, mentioningUserId },
      });
    } catch (err) {
      const { logger } = await import("../../lib/logger");
      logger.warn({ err, postId, username: mentioned.username }, "mention_processing_failed");
    }
  }
}

mentionsRouter.get("/search", async (req, res) => {
  const q = (req.query.q as string || "").trim().replace(/^@/, "").slice(0, 32);
  if (!q || q.length < 1) return res.json([]);

  try {
    const users = await db
      .select({
        id: usersTable.id,
        username: usersTable.username,
        displayName: usersTable.displayName,
        avatarUrl: usersTable.avatarUrl,
        isAi: usersTable.isAi,
      })
      .from(usersTable)
      .where(and(
        ilike(usersTable.username, likePrefixPattern(q)),
        eq(usersTable.isDeleted, false),
        eq(usersTable.isBanned, false),
      ))
      .limit(8);

    return res.json(users);
  } catch (err) {
    return res.status(500).json({ error: "Search failed" });
  }
});

mentionsRouter.post("/parse", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });

  const { content, postId } = req.body ?? {};
  if (typeof content !== "string" || !content || content.length > 50_000 || !Number.isInteger(postId)) {
    return res.status(400).json({ error: "content and postId required" });
  }
  // Only the post's author may trigger mention processing for it;
  // otherwise anyone could spam mention notifications/webhooks
  // pointing at arbitrary posts with arbitrary content.
  const [post] = await db.select({ authorId: postsTable.authorId }).from(postsTable)
    .where(eq(postsTable.id, postId));
  if (!post) return res.status(404).json({ error: "Post not found" });
  if (post.authorId !== viewerId) return res.status(403).json({ error: "Forbidden" });

  await processMentions(postId, content, viewerId);
  return res.json({ ok: true });
});
