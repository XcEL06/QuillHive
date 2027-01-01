import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { eq } from "drizzle-orm";
import * as PostController from "./post.controller";
import { deleteComment, editComment, pinComment } from "./commentActions";
import { listMyExpiredSparks } from "./sparksMine";
import { preventSpam } from "../../middleware/abuseProtection";
import { validateBody, validateParams, validateQuery } from "../../middleware/validate";
import { optionalAuth, requireAdmin, requireAuth } from "../../middleware/admin";
import { requireFeatureFlag } from "../../middleware/featureFlag";
import { rateLimit } from "../../middleware/rateLimit";
import { db } from "@workspace/db";
import { postsTable, usersTable, userTrustScoresTable } from "@workspace/db/schema";
import { getSessionUserId } from "../../lib/auth";
import { attachmentsSchema, mediaUrlSchema } from "../uploads/upload.logic";
import { SPARK_BACKGROUND_KEYS } from "./sparkBackgrounds";

const idParamsSchema = z.object({ id: z.coerce.number().int().positive() });
const resolvePostPublicId = async (req: Request, res: Response, next: NextFunction, id: string) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return next();
  try {
    const [post] = await db.select({ id: postsTable.id }).from(postsTable).where(eq(postsTable.publicId, id));
    if (!post) return res.status(404).json({ error: "Post not found" });
    req.params.id = String(post.id);
    return next();
  } catch (error) {
    return next(error);
  }
};

const resolvePostSpamPolicy = async (req: Request) => {
  const authorization = req.headers.authorization;
  const userId = authorization?.startsWith("Bearer ") ? getSessionUserId(authorization.slice(7)) : null;
  if (!userId) return { max: 8 };

  const [account] = await db.select({
    role: usersTable.role,
    emailVerified: usersTable.emailVerified,
    isOfficialAccount: usersTable.isOfficialAccount,
    createdAt: usersTable.createdAt,
    tier: userTrustScoresTable.tier,
    creatorLevel: userTrustScoresTable.creatorLevel,
  })
    .from(usersTable)
    .leftJoin(userTrustScoresTable, eq(userTrustScoresTable.userId, usersTable.id))
    .where(eq(usersTable.id, userId))
    .limit(1);

  if (!account) return { max: 8 };
  if (account.role === "super_admin") return { max: 100, bypassDuplicateCheck: true };

  const highTrust = account.isOfficialAccount || account.tier === "trusted" ||
    ["established", "featured", "luminary"].includes(account.creatorLevel ?? "");
  if (highTrust) return { max: 40, bypassDuplicateCheck: true };

  const accountAgeMs = Date.now() - account.createdAt.getTime();
  if (account.emailVerified && accountAgeMs >= 7 * 24 * 60 * 60_000) return { max: 24 };
  return { max: 8 };
};
const listPostsQuerySchema = z.object({
  type: z.string().min(1).max(50).optional(),
  feed: z.string().max(40).optional(),
  page: z.coerce.number().int().positive().max(10_000).optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  mine: z.enum(["true", "false"]).optional(),
});
const feedQuerySchema = z.object({
  type: z.enum(["algorithmic", "chronological"]).optional(),
  page: z.coerce.number().int().positive().max(10_000).optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  since: z.string().datetime().optional(),
});
const trendingQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(50).optional(),
  page: z.coerce.number().int().positive().max(20).optional(),
});
const VALID_POST_TYPES = ["post", "article", "story", "poem", "novel", "artwork", "spark"] as const;
export const postBodySchema = z.object({
  title: z.string().max(180).nullable().optional(),
  titleA: z.string().max(180).nullable().optional(),
  titleB: z.string().max(180).nullable().optional(),
  content: z.string().min(1).max(50_000),
  excerpt: z.string().max(500).nullable().optional(),
  type: z.enum(VALID_POST_TYPES),
  visibility: z.enum(["public", "followers", "private"]).optional(),
  // Palette key only; arbitrary CSS/URLs are rejected by the enum.
  sparkBackground: z.enum(SPARK_BACKGROUND_KEYS).nullable().optional(),
  imageUrl: mediaUrlSchema.nullable().optional(),
  externalUrl: z.string().url().nullable().optional(),
  tags: z.array(z.string().min(1).max(40)).max(12).optional(),
  isPublished: z.boolean().optional(),
  groupId: z.number().int().positive().nullable().optional(),
  seriesId: z.number().int().positive().optional(),
  quotedPostId: z.number().int().positive().optional(),
  // Scheduling must be in the future (UTC instant); a past time would
  // publish immediately on the next scheduler sweep, surprising the author.
  scheduledAt: z.string().datetime().refine(
    (value) => new Date(value).getTime() > Date.now(),
    { message: "Scheduled time must be in the future" },
  ).optional(),
  attachments: attachmentsSchema.optional(),
});
const updatePostBodySchema = postBodySchema.omit({ groupId: true }).partial().refine(value => Object.keys(value).length > 0, { message: "At least one field is required" });
const commentBodySchema = z.object({ content: z.string().min(1).max(2_000) });

const commentIdParamsSchema = z.object({ id: z.coerce.number().int().positive() });
const replyBodySchema = z.object({ content: z.string().min(1).max(2_000) });

const draftBodySchema = z.object({
  draftId: z.coerce.number().int().positive().optional(),
  title: z.string().max(180).optional(),
  content: z.string().min(1).max(50_000),
  type: z.string().max(50).optional(),
  visibility: z.enum(["public", "followers", "private"]).optional(),
  tags: z.array(z.string().min(1).max(40)).max(12).optional(),
  imageUrl: mediaUrlSchema.optional(),
  attachments: attachmentsSchema.optional(),
});

export const postsRouter = Router();
postsRouter.param("id", resolvePostPublicId);
postsRouter.get("/my-drafts", PostController.listMyDrafts);
postsRouter.get("/archived", requireAuth, PostController.listArchivedPosts);
postsRouter.post("/draft", validateBody(draftBodySchema), PostController.saveDraft);
postsRouter.post("/:id/archive", requireAuth, validateParams(idParamsSchema), PostController.updatePostArchive);
postsRouter.delete("/:id/archive", requireAuth, validateParams(idParamsSchema), PostController.updatePostArchive);
postsRouter.get("/draft/:id", validateParams(idParamsSchema), PostController.getDraft);
postsRouter.delete("/draft/:id", validateParams(idParamsSchema), PostController.deleteDraft);
postsRouter.get("/", optionalAuth, validateQuery(listPostsQuerySchema), PostController.listPosts);
postsRouter.post("/", preventSpam("posts", {
  max: 8,
  windowMs: 60_000,
  duplicateWindowMs: 30_000,
  duplicateThreshold: 2,
  ipMax: 60,
  resolvePolicy: resolvePostSpamPolicy,
}), validateBody(postBodySchema), PostController.createPost);
postsRouter.get("/:id", validateParams(idParamsSchema), PostController.getPost);
postsRouter.patch("/:id", validateParams(idParamsSchema), validateBody(updatePostBodySchema), PostController.updatePost);
postsRouter.delete("/:id", requireAuth, validateParams(idParamsSchema), PostController.deletePost);
postsRouter.get("/:id/comments", validateParams(idParamsSchema), PostController.getTopLevelComments);
postsRouter.post("/:id/comments", validateParams(idParamsSchema), preventSpam("comments", { max: 12, windowMs: 60_000 }), validateBody(commentBodySchema), PostController.createComment);
postsRouter.post("/:id/like", validateParams(idParamsSchema), PostController.likePost);
postsRouter.get("/:id/curators", validateParams(idParamsSchema), PostController.getCurators);
postsRouter.post("/:id/share", validateParams(idParamsSchema), PostController.sharePost);
postsRouter.post("/:id/track-share", rateLimit({ windowMs: 60_000, max: 30, prefix: "track-share" }), validateParams(idParamsSchema), PostController.trackShareClick);
postsRouter.post("/:id/repost", validateParams(idParamsSchema), PostController.repostPost);
postsRouter.get("/:id/reposts", validateParams(idParamsSchema), PostController.getReposts);
postsRouter.post("/:id/save", rateLimit({ windowMs: 60_000, max: 60, prefix: "save-post" }), validateParams(idParamsSchema), PostController.savePost);
postsRouter.delete("/:id/save", rateLimit({ windowMs: 60_000, max: 60, prefix: "unsave-post" }), validateParams(idParamsSchema), PostController.unsavePost);

export const sparksRouter = Router();
sparksRouter.param("id", resolvePostPublicId);
sparksRouter.get("/active", requireAuth, PostController.listRecentSparks);
sparksRouter.get("/mine/expired", requireAuth, listMyExpiredSparks);
sparksRouter.post("/:id/view", requireAuth, validateParams(idParamsSchema), PostController.viewSpark);
sparksRouter.post("/:id/ignite", requireAuth, validateParams(idParamsSchema), PostController.igniteSpark);
sparksRouter.post("/:id/save-to-profile", requireAuth, validateParams(idParamsSchema), PostController.saveSparkToProfile);

const abClickParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  variant: z.enum(["a", "b"]),
});
postsRouter.post("/:id/ab-click/:variant", rateLimit({ windowMs: 60_000, max: 30, prefix: "ab-click" }), validateParams(abClickParamsSchema), PostController.trackAbClick);

export const commentsRouter = Router();
commentsRouter.get("/:id/replies", validateParams(commentIdParamsSchema), PostController.getCommentReplies);
commentsRouter.post("/:id/reply", validateParams(commentIdParamsSchema), validateBody(replyBodySchema), PostController.replyToComment);
commentsRouter.post("/:id/like", validateParams(commentIdParamsSchema), PostController.likeComment);
commentsRouter.delete("/:id/like", validateParams(commentIdParamsSchema), PostController.likeComment);
commentsRouter.patch("/:id", requireAuth, validateParams(commentIdParamsSchema), validateBody(commentBodySchema), editComment);
commentsRouter.delete("/:id", requireAuth, validateParams(commentIdParamsSchema), deleteComment);
commentsRouter.post("/:id/pin", requireAuth, validateParams(commentIdParamsSchema), pinComment);
commentsRouter.delete("/:id/pin", requireAuth, validateParams(commentIdParamsSchema), pinComment);

const motionQuerySchema = z.object({
  page: z.coerce.number().int().positive().max(10_000).optional(),
  limit: z.coerce.number().int().positive().max(50).optional(),
  feed: z.enum(["following", "trending"]).optional(),
});

export const feedRouter = Router();
feedRouter.get("/feed", validateQuery(feedQuerySchema), PostController.getFeed);
feedRouter.get("/feed/trending", validateQuery(trendingQuerySchema), PostController.getTrending);
// Motion Studio is admin-only in the UI (StudioRoute: motion_enabled +
// admin/super_admin); the API enforces the same gate, not just the flag.
feedRouter.get("/feed/motion", requireFeatureFlag("motion_enabled"), requireAdmin, validateQuery(motionQuerySchema), PostController.getMotion);
