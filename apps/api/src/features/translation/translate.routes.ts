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
import { callAnthropic, consumeAnthropicTranslateBudget, getAnthropicConfig } from "../../routes/ai";
import { postVisibilityCondition } from "../posts/postVisibility";
import {
  SUPPORTED_TRANSLATE_LANGS,
  detectLanguage,
} from "./languageDetect";
import {
  canViewPostForTranslation,
  htmlToPlainText,
  translationCacheKey,
} from "./translate.service";
import {
  TranslationUnavailableError,
  translateWithProviders,
} from "./providers";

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
 * caches per entity + target language + content hash. Translation itself
 * runs through the provider chain in ./providers (free providers first,
 * Anthropic last); no Anthropic key is required for this endpoint.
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
      let rawTitle: string | null = null;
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
        rawTitle = row.title;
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
      const titleText = rawTitle ? htmlToPlainText(rawTitle) : "";
      if (!text) return res.status(400).json({ error: "Nothing to translate" });
      if (text.length > MAX_TRANSLATE_CHARS) {
        return res.status(413).json({ error: `Text too long to translate (max ${MAX_TRANSLATE_CHARS} chars)` });
      }

      const detected = detectLanguage(titleText ? `${titleText}\n${text}` : text);
      if (!detected) {
        return res.json({ skipped: true, reason: "undetected", detectedLang: null, targetLang });
      }
      if (detected.lang === targetLang) {
        return res.json({ skipped: true, reason: "same-language", detectedLang: detected.lang, targetLang });
      }

      // v2: cached value is JSON {title, body}; title was not translated before.
      const cacheKey = translationCacheKey(entityType, entityId, `v2\n${titleText}\n${text}`, targetLang);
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
          let cachedTitle: string | null = null;
          let cachedBody = cached.translatedText;
          try {
            const parsedCache = JSON.parse(cached.translatedText) as { title?: unknown; body?: unknown };
            if (typeof parsedCache.body === "string") {
              cachedBody = parsedCache.body;
              cachedTitle = typeof parsedCache.title === "string" ? parsedCache.title : null;
            }
          } catch { /* legacy plain-text cache entry */ }
          await db
            .update(translationCacheTable)
            .set({ hitCount: cached.hitCount + 1, updatedAt: new Date() })
            .where(eq(translationCacheTable.id, cached.id))
            .catch(() => undefined);
          return res.json({
            translatedText: cachedBody,
            translatedTitle: cachedTitle,
            detectedLang: detected.lang,
            targetLang,
            cached: true,
            // The cache does not record which provider produced the entry.
            provider: null,
          });
        }
      } catch (err) {
        logger.warn({ err }, "Translation cache lookup failed; proceeding without cache");
      }

      // Free providers first (MyMemory, then LibreTranslate when
      // configured), Anthropic as final fallback. A cache hit above calls
      // no provider. 503 only when every provider fails/unconfigured.
      let translatedText: string;
      let translatedTitle: string | null = null;
      let provider: string;
      const translateOne = (value: string) => translateWithProviders(
        { text: value, sourceLang: detected.lang, targetLang },
        {
          anthropic: {
            configured: Boolean(getAnthropicConfig()),
            translateChunk: (system, chunk, maxTokens, signal) => {
              if (!consumeAnthropicTranslateBudget(chunk.length)) {
                throw new Error("Daily Anthropic translation budget reached");
              }
              return callAnthropic(system, chunk, maxTokens, signal);
            },
          },
        },
      );
      try {
        const result = await translateOne(text);
        translatedText = result.translatedText;
        provider = result.provider;
        if (titleText) {
          // Title failure must not lose a good body translation.
          translatedTitle = await translateOne(titleText)
            .then((r) => r.translatedText.trim() || null)
            .catch(() => null);
        }
      } catch (err) {
        if (err instanceof TranslationUnavailableError) {
          logger.warn({ attempts: err.attempts }, "All translation providers failed");
          return res.status(503).json({
            error: "translation_unavailable",
            message: "Translation is temporarily unavailable. Please try again later.",
          });
        }
        throw err;
      }

      try {
        await db.insert(translationCacheTable).values({
          originalHash: cacheKey,
          sourceLang: detected.lang,
          targetLang,
          translatedText: JSON.stringify({ title: translatedTitle, body: translatedText }),
        });
      } catch (err) {
        logger.warn({ err }, "Translation cache write failed");
      }

      return res.json({
        translatedText,
        translatedTitle,
        detectedLang: detected.lang,
        targetLang,
        cached: false,
        provider,
      });
    } catch (err) {
      logger.error({ err }, "Inline translation failed");
      return res.status(502).json({ error: "Translation service unavailable" });
    }
  },
);
