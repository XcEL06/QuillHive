import { mkdir, readFile, writeFile, access, unlink, stat } from "fs/promises";
import { createReadStream } from "fs";
import path from "path";
import { randomBytes } from "crypto";
import { Router, type Request, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import sharp from "sharp";
import { v2 as cloudinary } from "cloudinary";
import { db } from "@workspace/db";
import { conversationParticipantsTable, conversationsTable, messagesTable, uploadedFilesTable } from "@workspace/db/schema";
import { and, eq, gte, like, or, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/admin";
import { validateBody, validateParams, validateQuery } from "../../middleware/validate";
import { logger } from "../../lib/logger";
import { rateLimit } from "../../middleware/rateLimit";
import { withTimeout } from "../../lib/resilience";
import { isFeatureEnabled } from "../../lib/featureFlags";
import {
  MAX_UPLOAD_SIZE,
  PRIVATE_UPLOAD_CATEGORIES,
  canAccessPrivateUpload,
  isPrivateUpload,
  UPLOAD_CATEGORIES,
  cloudinaryResourceType,
  extensionForMimeType,
  normalizeCategory,
  resolveStorageConfig,
  uploadGate,
  validateUpload,
  type UploadCategory,
} from "./upload.logic";

// Cloudinary is configured per upload from the current env (not once at
// import time), so a missing/rotated variable is reported accurately
// instead of the SDK silently using stale or empty credentials.
async function uploadToCloudinary(
  config: { cloudName: string; apiKey: string; apiSecret: string },
  buffer: Buffer,
  mimeType: string,
  category: string,
): Promise<{ url: string; publicId: string; resourceType: string; variants?: Record<number, string> }> {
  cloudinary.config({
    cloud_name: config.cloudName,
    api_key: config.apiKey,
    api_secret: config.apiSecret,
    secure: true,
  });
  const resourceType = cloudinaryResourceType(mimeType);

  const result = await withTimeout(new Promise<{ secure_url: string; public_id: string }>((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        resource_type: resourceType,
        folder: `quillhive/${category}`,
        use_filename: false,
        unique_filename: true,
        // quality/fetch_format are image/video transformations; passing them
        // for raw documents makes Cloudinary reject the upload.
        ...(resourceType === "raw" ? {} : { quality: "auto", fetch_format: "auto" }),
      },
      (err, res) => {
        if (err) return reject(err);
        if (!res?.secure_url) return reject(new Error("Cloudinary returned no file URL"));
        resolve(res as { secure_url: string; public_id: string });
      },
    );
    stream.end(buffer);
  }), 60_000, "cloudinary");

  const isImgVariant = mimeType.startsWith("image/") && mimeType !== "image/gif";
  const variants: Record<number, string> | undefined = isImgVariant
    ? {
        400: cloudinary.url(result.public_id, { width: 400, crop: "scale", quality: "auto", fetch_format: "auto", secure: true }),
        800: cloudinary.url(result.public_id, { width: 800, crop: "scale", quality: "auto", fetch_format: "auto", secure: true }),
        1600: cloudinary.url(result.public_id, { width: 1600, crop: "scale", quality: "auto", fetch_format: "auto", secure: true }),
      }
    : undefined;

  return { url: result.secure_url, publicId: result.public_id, resourceType, variants };
}

async function deleteFromCloudinary(publicId: string, resourceType: string): Promise<void> {
  try {
    await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType as "image" | "video" | "raw",
    });
  } catch (err) {
    logger.warn({ err, publicId }, "cloudinary_orphan_cleanup_failed");
  }
}

// ─── Local storage helpers ────────────────────────────────────────────────────
const IMAGE_VARIANT_WIDTHS = [400, 800, 1600] as const;
type VariantWidth = (typeof IMAGE_VARIANT_WIDTHS)[number];

function variantPath(originalPath: string, width: VariantWidth): string {
  const ext = path.extname(originalPath);
  const base = originalPath.slice(0, originalPath.length - ext.length);
  return `${base}-w${width}.webp`;
}

async function generateImageVariants(originalPath: string, mimeType: string): Promise<void> {
  if (!mimeType.startsWith("image/") || mimeType === "image/gif") return;
  try {
    const meta = await sharp(originalPath, { failOn: "none" }).metadata();
    const srcWidth = meta.width ?? 0;
    await Promise.all(
      IMAGE_VARIANT_WIDTHS.map(async (w) => {
        const targetWidth = srcWidth > 0 && srcWidth < w ? srcWidth : w;
        await sharp(originalPath, { failOn: "none" })
          .rotate()
          .resize({ width: targetWidth, withoutEnlargement: true })
          .webp({ quality: 82 })
          .toFile(variantPath(originalPath, w));
      }),
    );
  } catch (err) {
    logger.warn({ err, originalPath }, "image_variant_generation_failed");
  }
}

async function removeLocalFile(storagePath: string): Promise<void> {
  await Promise.allSettled([
    unlink(storagePath),
    ...IMAGE_VARIANT_WIDTHS.map((w) => unlink(variantPath(storagePath, w))),
  ]);
}

// ─── Upload processing ────────────────────────────────────────────────────────

const uploadSchema = z.object({
  filename: z.string().min(1).max(180),
  mimeType: z.string().min(3).max(180),
  dataBase64: z.string().min(1),
  category: z.enum(UPLOAD_CATEGORIES).optional(),
});

const uploadMemory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_SIZE, files: 1, fields: 4 },
});

interface StoredUpload {
  url: string;
  variants?: Record<number, string>;
  provider: "cloudinary" | "local";
  storagePath: string;
  cleanup: () => Promise<void>;
}

async function processUpload({
  fileName,
  mimeType: declaredMimeType,
  buffer,
  category,
  userId,
  role,
  res,
}: {
  fileName: string;
  mimeType: string;
  buffer: Buffer;
  category: UploadCategory;
  userId: number;
  role?: string | null;
  res: Response;
}) {
  const validation = validateUpload({
    mimeType: declaredMimeType,
    byteLength: buffer.byteLength,
    buffer,
    category,
  });
  if (!validation.ok) {
    return res.status(validation.status).json({ error: validation.error });
  }
  const mimeType = validation.mimeType;

  // Feature/role gates are enforced server-side, not just hidden in the
  // UI: Spark media follows quick_posts_enabled (25MB video cap, separate
  // from Motion), Motion/public video requires motion_enabled + admin
  // (matching the admin-only Studio UI), Gallery uploads require
  // gallery_enabled. See uploadGate for the full matrix.
  const [motionEnabled, quickPostsEnabled, galleryEnabled] = await Promise.all([
    isFeatureEnabled("motion_enabled"),
    isFeatureEnabled("quick_posts_enabled"),
    isFeatureEnabled("gallery_enabled"),
  ]);
  const gate = uploadGate({ category, mimeType, role, motionEnabled, quickPostsEnabled, galleryEnabled });
  if (!gate.ok) {
    return res.status(gate.status).json({ error: gate.error, ...(gate.feature ? { feature: gate.feature } : {}) });
  }

  // Per-user daily quota (files + bytes) so one account cannot exhaust
  // storage/bandwidth. Counts come from the upload records table.
  const maxFiles = Number.parseInt(process.env.UPLOAD_DAILY_MAX_FILES ?? "100", 10);
  const maxBytes = Number.parseInt(process.env.UPLOAD_DAILY_MAX_BYTES ?? String(500 * 1024 * 1024), 10);
  const since = new Date(Date.now() - 24 * 60 * 60_000);
  const [usage] = await db
    .select({
      count: sql<number>`count(*)::int`,
      bytes: sql<number>`coalesce(sum(${uploadedFilesTable.sizeBytes}), 0)::bigint`,
    })
    .from(uploadedFilesTable)
    .where(and(eq(uploadedFilesTable.ownerId, userId), gte(uploadedFilesTable.createdAt, since)));
  if ((usage?.count ?? 0) >= maxFiles || Number(usage?.bytes ?? 0) + buffer.byteLength > maxBytes) {
    return res.status(429).json({
      error: "Daily upload quota reached. Please try again tomorrow.",
      code: "upload_quota_exceeded",
    });
  }

  const storage = resolveStorageConfig();
  if (storage.kind === "unconfigured") {
    // Fail loudly with the exact missing variables; never save a record
    // pointing at a file that was not stored durably.
    logger.error({ missing: storage.missing }, "upload_storage_unconfigured");
    return res.status(503).json({ error: storage.error, missing: storage.missing });
  }

  const moderationStatus =
    mimeType.startsWith("image/") || mimeType.startsWith("text/") || mimeType === "application/pdf"
      ? "approved"
      : "pending_review";

  let stored: StoredUpload;
  try {
    if (storage.kind === "cloudinary") {
      // Every allowed type goes to Cloudinary (documents/audio included).
      // Previously only image/video did, so attachments 503'd in production
      // even with Cloudinary configured, and a Cloudinary failure silently
      // fell back to ephemeral local disk.
      const uploaded = await uploadToCloudinary(storage, buffer, mimeType, category);
      stored = {
        url: uploaded.url,
        variants: uploaded.variants,
        provider: "cloudinary",
        storagePath: uploaded.url,
        cleanup: () => deleteFromCloudinary(uploaded.publicId, uploaded.resourceType),
      };
    } else {
      const dir = path.resolve(storage.uploadsDir || path.join(process.cwd(), "uploads"));
      await mkdir(dir, { recursive: true });
      const storedName = `${Date.now()}-${randomBytes(8).toString("hex")}${extensionForMimeType(mimeType)}`;
      const storagePath = path.join(dir, storedName);
      await writeFile(storagePath, buffer);
      await generateImageVariants(storagePath, mimeType);
      stored = {
        url: "",
        provider: "local",
        storagePath,
        cleanup: () => removeLocalFile(storagePath),
      };
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : "unknown storage error";
    logger.error({ err, provider: storage.kind }, "upload_storage_failed");
    return res.status(502).json({
      error: `File storage failed (${storage.kind}): ${reason}. Please try again; if this persists, check the storage configuration.`,
    });
  }

  let file: typeof uploadedFilesTable.$inferSelect;
  try {
    [file] = await db
      .insert(uploadedFilesTable)
      .values({
        ownerId: userId,
        originalName: fileName.slice(0, 180),
        storagePath: stored.storagePath,
        mimeType,
        sizeBytes: buffer.byteLength,
        category,
        moderationStatus,
      })
      .returning();
    if (!file) throw new Error("upload record was not created");
  } catch (err) {
    // No orphan bytes without a record, and no record without bytes.
    await stored.cleanup();
    logger.error({ err }, "upload_record_insert_failed");
    return res.status(500).json({ error: "The file was stored but could not be recorded. Please upload it again." });
  }

  const isPrivateFile = PRIVATE_UPLOAD_CATEGORIES.has(category) || moderationStatus !== "approved";
  const url = stored.provider === "local" || isPrivateFile ? `/api/file/${file.id}` : stored.url;
  const isImage = mimeType.startsWith("image/") && mimeType !== "image/gif";
  const variants =
    stored.variants ??
    (stored.provider === "local" && isImage
      ? Object.fromEntries(IMAGE_VARIANT_WIDTHS.map((w) => [w, `/api/file/${file.id}?w=${w}`]))
      : undefined);

  // Explicit response shape: never leak the server filesystem path.
  return res.status(201).json({
    id: file.id,
    ownerId: file.ownerId,
    originalName: file.originalName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    category: file.category,
    moderationStatus: file.moderationStatus,
    createdAt: file.createdAt,
    url,
    variants,
    provider: stored.provider,
  });
}

export const uploadRouter = Router();

uploadRouter.post("/", requireAuth, rateLimit({ windowMs: 60_000, max: 60, prefix: "upload" }), async (req: any, res: Response) => {
  const contentType = String(req.headers["content-type"] ?? "");

  if (contentType.includes("multipart/form-data")) {
    return uploadMemory.single("file")(req, res, async (multerError: any) => {
      try {
        if (multerError) {
          if (multerError.code === "LIMIT_FILE_SIZE") {
            return res.status(413).json({ error: "File exceeds the 50MB limit." });
          }
          if (multerError.code === "LIMIT_UNEXPECTED_FILE") {
            return res.status(400).json({
              error: `Unexpected file field "${multerError.field ?? ""}". Send the file in the "file" field.`,
            });
          }
          return res.status(400).json({ error: multerError.message || "Upload failed." });
        }

        const file = req.file as Express.Multer.File | undefined;
        if (!file) {
          return res.status(400).json({ error: 'No file uploaded. Send the file in the "file" field.' });
        }

        return await processUpload({
          fileName: file.originalname || "upload.bin",
          mimeType: file.mimetype || "application/octet-stream",
          buffer: file.buffer,
          category: normalizeCategory(req.body?.category),
          userId: req.currentUser.id,
          role: req.currentUser.role,
          res,
        });
      } catch (err) {
        logger.error({ err }, "upload_multipart_failed");
        if (!res.headersSent) {
          return res.status(500).json({ error: "Upload failed unexpectedly. Please try again." });
        }
      }
    });
  }

  return validateBody(uploadSchema)(req, res, async () => {
    try {
      const { filename, mimeType, dataBase64, category = "general" } = req.body;
      const cleaned = String(dataBase64).replace(/\s/g, "");
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
        return res.status(400).json({ error: "dataBase64 is not valid base64." });
      }
      const buffer = Buffer.from(cleaned, "base64");
      return await processUpload({
        fileName: filename,
        mimeType,
        buffer,
        category: normalizeCategory(category),
        userId: req.currentUser.id,
        role: req.currentUser.role,
        res,
      });
    } catch (err) {
      logger.error({ err }, "upload_base64_failed");
      if (!res.headersSent) {
        return res.status(500).json({ error: "Upload failed unexpectedly. Please try again." });
      }
    }
  });
});

const INLINE_MIME_PREFIXES = ["image/", "video/", "audio/"];

uploadRouter.get(
  "/:id",
  validateParams(z.object({ id: z.coerce.number().int().positive() })),
  validateQuery(z.object({ w: z.coerce.number().int().optional() })),
  async (req: Request, res: Response) => {
    const [file] = await db
      .select()
      .from(uploadedFilesTable)
      .where(eq(uploadedFilesTable.id, Number(req.params.id)));
    if (!file) return res.status(404).json({ error: "File not found" });

    // Support/moderation uploads and files still pending review are not
    // public: ids are sequential, so an unauthenticated GET would let
    // anyone enumerate private/unreviewed attachments.
    const isPrivateFile = isPrivateUpload(file);
    if (isPrivateFile) {
      let authorized = false;
      await new Promise<void>((resolve) => {
        void requireAuth(req, res, () => {
          authorized = true;
          resolve();
        }).then(() => resolve());
      });
      if (!authorized || res.headersSent) return;
      const currentUser = (req as any).currentUser;
      // DM attachment: the recipient may open it only if a message in a
      // conversation they participate in actually references this file
      // (owner alone can access it before it is sent). Blocked threads do
      // not grant access; reported evidence stays reachable by staff via
      // the staff roles in canAccessPrivateUpload.
      let isConversationParticipant = false;
      if (file.category === "message" && currentUser && file.ownerId !== currentUser.id) {
        const refs = await db
          .select({ conversationId: messagesTable.conversationId })
          .from(messagesTable)
          .innerJoin(conversationParticipantsTable, and(
            eq(conversationParticipantsTable.conversationId, messagesTable.conversationId),
            eq(conversationParticipantsTable.userId, currentUser.id),
          ))
          .innerJoin(conversationsTable, eq(conversationsTable.id, messagesTable.conversationId))
          .where(and(
            eq(messagesTable.senderId, file.ownerId ?? -1),
            or(
              like(messagesTable.content, `%/api/file/${file.id}%`),
              eq(messagesTable.content, file.storagePath),
              like(messagesTable.content, `%${file.storagePath}%`),
            ),
          ))
          .limit(5);
        for (const ref of refs) {
          const participants = await db.select({ userId: conversationParticipantsTable.userId })
            .from(conversationParticipantsTable)
            .where(eq(conversationParticipantsTable.conversationId, ref.conversationId));
          const { isBlockedBetween } = await import("../safety/blocks.service");
          const others = participants.filter((entry) => entry.userId !== currentUser.id);
          let blocked = false;
          for (const other of others) {
            if (await isBlockedBetween(currentUser.id, other.userId)) { blocked = true; break; }
          }
          if (!blocked) { isConversationParticipant = true; break; }
        }
      }
      if (!canAccessPrivateUpload(file, currentUser, { isConversationParticipant })) {
        return res.status(403).json({ error: "You do not have access to this file." });
      }
    }

    res.setHeader("X-Content-Type-Options", "nosniff");

    if (/^https:\/\//i.test(file.storagePath)) {
      if (isPrivateFile) {
        // Never redirect a private file: the redirect target is a public
        // CDN URL that anyone holding it could reuse forever, bypassing
        // the owner/staff check above. Proxy the bytes instead (support
        // attachments are capped at 10 MB) and keep them uncacheable.
        try {
          const upstream = await fetch(file.storagePath, { signal: AbortSignal.timeout(30_000) });
          if (!upstream.ok || !upstream.body) {
            return res.status(502).json({ error: "File is temporarily unavailable." });
          }
          res.setHeader("Content-Type", file.mimeType);
          res.setHeader("Cache-Control", "private, no-store");
          const inlinePrivate = INLINE_MIME_PREFIXES.some((prefix) => file.mimeType.startsWith(prefix))
            || file.mimeType === "application/pdf" || file.mimeType.startsWith("text/");
          res.setHeader(
            "Content-Disposition",
            `${inlinePrivate ? "inline" : "attachment"}; filename="${file.originalName.replace(/["\r\n]/g, "")}"`,
          );
          const { Readable } = await import("stream");
          return Readable.fromWeb(upstream.body as any).pipe(res);
        } catch (err) {
          logger.error({ err, fileId: file.id }, "private_file_proxy_failed");
          return res.status(502).json({ error: "File is temporarily unavailable." });
        }
      }
      // Let browsers/CDNs cache the redirect for public files so repeat
      // views go straight to the CDN instead of hitting this API (and
      // its bandwidth) every time.
      res.setHeader("Cache-Control", "public, max-age=86400");
      return res.redirect(302, file.storagePath);
    }

    const requestedWidth = req.query.w ? Number(req.query.w) : null;
    const useVariant =
      requestedWidth !== null &&
      (IMAGE_VARIANT_WIDTHS as readonly number[]).includes(requestedWidth) &&
      file.mimeType.startsWith("image/") &&
      file.mimeType !== "image/gif";

    if (useVariant) {
      const vp = variantPath(file.storagePath, requestedWidth as VariantWidth);
      try {
        await access(vp);
        const data = await readFile(vp);
        res.setHeader("Content-Type", "image/webp");
        res.setHeader(
          "Cache-Control",
          isPrivateFile ? "private, no-store" : "public, max-age=31536000, immutable",
        );
        return res.send(data);
      } catch {
        /* fall through to the original */
      }
    }

    try {
      const info = await stat(file.storagePath);
      const inline =
        INLINE_MIME_PREFIXES.some((prefix) => file.mimeType.startsWith(prefix)) ||
        file.mimeType === "application/pdf" ||
        file.mimeType.startsWith("text/");
      res.setHeader("Content-Type", file.mimeType);
      res.setHeader(
        "Content-Disposition",
        `${inline ? "inline" : "attachment"}; filename="${file.originalName.replace(/["\r\n]/g, "")}"`,
      );
      res.setHeader(
        "Cache-Control",
        isPrivateFile
          ? "private, no-store"
          : "public, max-age=31536000, immutable",
      );
      // Stream with HTTP Range support: previously the whole file was
      // read into memory and sent in full on every request, so video
      // playback/seeking re-downloaded the entire file repeatedly.
      res.setHeader("Accept-Ranges", "bytes");
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
      if (range && (range[1] !== "" || range[2] !== "")) {
        let start = range[1] === "" ? Math.max(0, info.size - Number(range[2])) : Number(range[1]);
        let end = range[1] === "" || range[2] === "" ? info.size - 1 : Math.min(Number(range[2]), info.size - 1);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= info.size) {
          res.setHeader("Content-Range", `bytes */${info.size}`);
          return res.status(416).end();
        }
        res.status(206);
        res.setHeader("Content-Range", `bytes ${start}-${end}/${info.size}`);
        res.setHeader("Content-Length", String(end - start + 1));
        return createReadStream(file.storagePath, { start, end }).pipe(res);
      }
      res.setHeader("Content-Length", String(info.size));
      return createReadStream(file.storagePath).pipe(res);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        logger.warn({ fileId: file.id }, "uploaded_file_bytes_missing");
        return res
          .status(410)
          .json({ error: "This file is no longer available. Please upload it again." });
      }
      throw error;
    }
  },
);
