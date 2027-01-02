import type { Request, Response } from "express";
import { db } from "@workspace/db";
import { commentsTable, postsTable } from "@workspace/db/schema";
import { and, eq, ne } from "drizzle-orm";
import { getViewerId } from "../../lib/auth-types";
import { sanitizePlain } from "../../lib/sanitize";

/**
 * Comment edit / soft-delete / pin.
 * - Author may edit and soft-delete their own comment.
 * - Post author may remove (soft-delete) and pin/unpin comments on
 *   their own post. Pinning is single-pin per post.
 * Soft-deleted rows stay for reports/appeals evidence and are filtered
 * out of every listing.
 */
async function loadCommentWithPost(commentId: number) {
  const [row] = await db
    .select({ comment: commentsTable, postAuthorId: postsTable.authorId })
    .from(commentsTable)
    .innerJoin(postsTable, eq(postsTable.id, commentsTable.postId))
    .where(and(eq(commentsTable.id, commentId), eq(commentsTable.isDeleted, false)));
  return row ?? null;
}

export async function editComment(req: Request, res: Response) {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const commentId = Number(req.params.id);
  const content = typeof req.body?.content === "string" ? sanitizePlain(req.body.content) : "";
  if (!Number.isInteger(commentId) || commentId <= 0) return res.status(400).json({ error: "Invalid comment id" });
  if (!content || content.length > 2_000) return res.status(400).json({ error: "Comment must be 1-2000 characters" });
  const row = await loadCommentWithPost(commentId);
  if (!row) return res.status(404).json({ error: "Comment not found" });
  if (row.comment.authorId !== viewerId) return res.status(403).json({ error: "You can only edit your own comments" });
  const [updated] = await db.update(commentsTable)
    .set({ content, editedAt: new Date() })
    .where(eq(commentsTable.id, commentId))
    .returning();
  return res.json(updated);
}

export async function deleteComment(req: Request, res: Response) {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const commentId = Number(req.params.id);
  if (!Number.isInteger(commentId) || commentId <= 0) return res.status(400).json({ error: "Invalid comment id" });
  const row = await loadCommentWithPost(commentId);
  if (!row) return res.status(404).json({ error: "Comment not found" });
  const isCommentAuthor = row.comment.authorId === viewerId;
  const isPostAuthor = row.postAuthorId === viewerId;
  if (!isCommentAuthor && !isPostAuthor) {
    return res.status(403).json({ error: "Only the comment author or post author can remove this comment" });
  }
  await db.update(commentsTable)
    .set({ isDeleted: true, isPinned: false })
    .where(eq(commentsTable.id, commentId));
  return res.json({ ok: true, removedBy: isCommentAuthor ? "author" : "post_author" });
}

export async function pinComment(req: Request, res: Response) {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const commentId = Number(req.params.id);
  if (!Number.isInteger(commentId) || commentId <= 0) return res.status(400).json({ error: "Invalid comment id" });
  const row = await loadCommentWithPost(commentId);
  if (!row) return res.status(404).json({ error: "Comment not found" });
  if (row.postAuthorId !== viewerId) return res.status(403).json({ error: "Only the post author can pin comments" });
  const pin = req.method !== "DELETE";
  await db.transaction(async (tx) => {
    if (pin) {
      await tx.update(commentsTable).set({ isPinned: false })
        .where(and(eq(commentsTable.postId, row.comment.postId), ne(commentsTable.id, commentId)));
    }
    await tx.update(commentsTable).set({ isPinned: pin }).where(eq(commentsTable.id, commentId));
  });
  return res.json({ ok: true, isPinned: pin });
}
