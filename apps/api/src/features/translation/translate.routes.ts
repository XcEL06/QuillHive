import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  commentsTable,
  followsTable,
  groupMembersTable,
  groupsTable,
  postsTable,
  translationCacheTable,
} from "@workspace/db/schema";
import { requireAuth } from "../../middleware/admin";
import { rateLimit } from "../../middleware/rateLimit";
import { logger } from "../../lib/logger";
import { callAnthropic, getAnthropicConfig } from "../../routes/ai";
import { postVisibilityCondition } from "../posts/postVisibility";
import {
  SUPPORTED_TRANSLATE_LANGS,
  detectLanguage,
} from "./languageDetect";
import {
  canViewPostForTranslation,
  chunkText,
  htmlToPlainText,
  translationCacheKey,
  translationSystemPrompt,
} from "./translate.service";

export const translateRouter = Router();

const MAX_TRANSLATE_CHARS = 20_000;

const translateBodySchema = z.object({
  entityType: z.enum(["post", "comment"]),
  entityId: z.number().int().positive(),
  targetLang: z.enum(SUPPORTED_TRANSLATE_LANGS),
});

interface AuthedReq extends Request {
  currentUser: { id: number; role?: string };
}

/**
 * Inline post/comment translation for any signed-in user.
 *
 * The legacy /api/ai/translate endpoint is admin-gated (the whole AI router
 * is), accepts raw client-supplied text, and has no visibility check, so it
 * cannot serve this feature. Here the server resolves the entity, enforces
 * the same visibility as reading it, detects the source language, and
 * caches per entity + target language + content hash.
 */
translateRouter.post(
  "/",
  requireAuth,
  rateLimit({ windowMs: 60_000, max: 30, prefix: "translate" }),
  async (req: Request, res: Response) => {
    const viewer = (req as AuthedReq).currentUser;
    const parsed = translateBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "invalid_request", issues: parsed.error.issues });
    }
    const { entityType, entityId, targetLang } = parsed.data;
    const isAdmin = viewer.role === "admin" || viewer.role === "super_admin";

    try {
      // Resolve the entity and its parent post (for comments) under the
      // normal post-visibility condition, then apply the explicit gate.
      let rawText: string;
      let post: typeof postsTable.$inferSelect;
      if (entityType === "post") {
        const [row] = await db
          .select()
          .from(postsTable)
          .where(and(
            eq(postsTable.id, entityId),
            postVisibilityCondition(viewer.id, viewer.role === "super_admin"),
          ))
          .limit(1);
        if (!row) return res.status(404).json({ error: "Post not found" });
        post = row;
        rawText = row.content;
      } else {
        const [row] = await db
          .select({ comment: commentsTable, post: postsTable })
          .from(commentsTable)
          .innerJoin(postsTable, eq(commentsTable.postId, postsTable.id))
          .where(and(
            eq(commentsTable.id, entityId),
            postVisibilityCondition(viewer.id, viewer.role === "super_admin"),
          ))
          .limit(1);
        if (!row) return res.status(404).json({ error: "Comment not found" });
        post = row.post;
        rawText = row.comment.content;
      }

      const [follow] = post.authorId === viewer.id
        ? [undefined]
        : await db
            .select({ id: followsTable.id })
            .from(followsTable)
            .where(and(
              eq(followsTable.followerId, viewer.id),
              eq(followsTable.followingId, post.authorId),
            ))
            .limit(1);

      let groupPrivacy: string | null = null;
      let isGroupMember = false;
      if (post.groupId !== null) {
        const [group] = await db
          .select({ privacy: groupsTable.privacy, isDeleted: groupsTable.isDeleted })
          .from(groupsTable)
          .where(eq(groupsTable.id, post.groupId))
          .limit(1);
        if (!group || group.isDeleted) return res.status(404).json({ error: "Post not found" });
        groupPrivacy = group.privacy;
        if (groupPrivacy === "private" && post.authorId !== viewer.id && !isAdmin) {
          const [member] = await db
            .select({ id: groupMembersTable.id })
            .from(groupMembersTable)
            .where(and(
              eq(groupMembersTable.groupId, post.groupId),
              eq(groupMembersTable.userId, viewer.id),
            ))
            .limit(1);
          isGroupMember = Boolean(member);
        }
      }

      if (!canViewPostForTranslation(post, viewer.id, {
        followsAuthor: Boolean(follow),
        isGroupMember,
        groupPrivacy,
        isAdmin,
      })) {
        return res.status(404).json({ error: entityType === "post" ? "Post not found" : "Comment not found" });
      }

      const text = htmlToPlainText(rawText);
      if (!text) return res.status(400).json({ error: "Nothing to translate" });
      if (text.length > MAX_TRANSLATE_CHARS) {
        return res.status(413).json({ error: `Text too long to translate (max ${MAX_TRANSLATE_CHARS} chars)` });
      }

      const detected = detectLanguage(text);
      if (!detected) {
        return res.json({ skipped: true, reason: "undetected", detectedLang: null, targetLang });
      }
      if (detected.lang === targetLang) {
        return res.json({ skipped: true, reason: "same-language", detectedLang: detected.lang, targetLang });
      }

      const cacheKey = translationCacheKey(entityType, entityId, text, targetLang);
      try {
        const [cached] = await db
          .select()
          .from(translationCacheTable)
          .where(and(
            eq(translationCacheTable.originalHash, cacheKey),
            eq(translationCacheTable.targetLang, targetLang),
          ))
          .limit(1);
        if (cached) {
          await db
            .update(translationCacheTable)
            .set({ hitCount: cached.hitCount + 1, updatedAt: new Date() })
            .where(eq(translationCacheTable.id, cached.id))
            .catch(() => undefined);
          return res.json({
            translatedText: cached.translatedText,
            detectedLang: detected.lang,
            targetLang,
            cached: true,
          });
        }
      } catch (err) {
        logger.warn({ err }, "Translation cache lookup failed; proceeding without cache");
      }

      if (!getAnthropicConfig()) {
        return res.status(503).json({
          error: "translation_unavailable",
          message: "Translation is not configured on the server (ANTHROPIC_API_KEY missing).",
        });
      }

      const chunks = chunkText(text);
      const translatedChunks: string[] = [];
      for (const chunk of chunks) {
        translatedChunks.push(await callAnthropic(
          translationSystemPrompt(targetLang),
          chunk,
          Math.min(Math.max(512, chunk.length * 2), 8192),
        ));
      }
      const translatedText = translatedChunks.join("\n\n").trim();
      if (!translatedText) {
        return res.status(502).json({ error: "Translation service returned an empty result" });
      }

      try {
        await db.insert(translationCacheTable).values({
          originalHash: cacheKey,
          sourceLang: detected.lang,
          targetLang,
          translatedText,
        });
      } catch (err) {
        logger.warn({ err }, "Translation cache write failed");
      }

      return res.json({
        translatedText,
        detectedLang: detected.lang,
        targetLang,
        cached: false,
      });
    } catch (err) {
      logger.error({ err }, "Inline translation failed");
      return res.status(502).json({ error: "Translation service unavailable" });
    }
  },
);
