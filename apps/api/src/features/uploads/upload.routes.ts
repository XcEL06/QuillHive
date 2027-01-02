import { mkdir, readFile, writeFile, access, unlink, stat } from "fs/promises";
import { createReadStream } from "fs";
import path from "path";
import { randomBytes } from "crypto";
import { Router, type Request, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import sharp from "sharp";
import { db } from "@workspace/db";
import { conversationParticipantsTable, conversationsTable, messagesTable, uploadedFilesTable } from "@workspace/db/schema";
import { and, eq, gte, like, or, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/admin";
import { validateBody, validateParams, validateQuery } from "../../middleware/validate";
import { logger } from "../../lib/logger";
import { rateLimit } from "../../middleware/rateLimit";
import { isFeatureEnabled } from "../../lib/featureFlags";
import {
  MAX_UPLOAD_SIZE,
  canAccessPrivateUpload,
  extensionForMimeType,
  initialModerationStatus,
  isInlineSafeMimeType,
  isPrivateUpload,
  safeDownloadFilename,
  safeFileServing,
  normalizeCategory,
  parseOwnCloudinaryUrl,
  resolveStorageConfig,
  UPLOAD_CATEGORIES,
  uploadGate,
  validateUpload,
  type UploadCategory,
} from "./upload.logic";
import { createCloudinaryGateway } from "./upload.cloudinary";
import { finaliseUpload, signUpload, sweepExpiredUploadIntents, type UploadDeps } from "./upload.service";
import { drizzleUploadStore } from "./upload.store";

const uploadDeps: UploadDeps = {
  store: drizzleUploadStore,
  gateway: createCloudinaryGateway,
};

// Orphan sweep: expired intents (uploaded-never-finalised or never
// uploaded) are destroyed in Cloudinary in bounded batches. Guarded so
// hot reloads / multiple imports never stack intervals; unref'd so it
// never keeps the process alive. No-ops unless Cloudinary is configured.
const sweepGlobal = globalThis as { __quillhiveUploadSweep?: NodeJS.Timeout };
if (!sweepGlobal.__quillhiveUploadSweep && process.env.NODE_ENV !== "test") {
  sweepGlobal.__quillhiveUploadSweep = setInterval(() => {
    void sweepExpiredUploadIntents(uploadDeps).catch((err) =>
      logger.warn({ err }, "upload_intent_sweep_failed"),
    );
  }, 15 * 60_000);
  sweepGlobal.__quillhiveUploadSweep.unref?.();
}
export { sweepExpiredUploadIntents };

// ─── Local (development-only) storage helpers ─────────────────────────────────
// The multipart/base64 path below exists ONLY for local development with
// ALLOW_LOCAL_UPLOADS=true. In production file bytes go browser ->
// Cloudinary directly (sign/finalise); this API never receives them.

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

async function uploadGateFlags() {
  const [motionEnabled, quickPostsEnabled, galleryEnabled] = await Promise.all([
    isFeatureEnabled("motion_enabled"),
    isFeatureEnabled("quick_posts_enabled"),
    isFeatureEnabled("gallery_enabled"),
  ]);
  return { motionEnabled, quickPostsEnabled, galleryEnabled };
}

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

/** Development-only local upload; production never reaches this. */
async function processLocalUpload({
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

  const flags = await uploadGateFlags();
  const gate = uploadGate({ category, mimeType, role, ...flags });
  if (!gate.ok) {
    return res.status(gate.status).json({ error: gate.error, ...(gate.feature ? { feature: gate.feature } : {}) });
  }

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
  if (storage.kind !== "local") {
    // Reached only if config changed mid-request; fail loudly.
    const missing = storage.kind === "unconfigured" ? storage.missing : [];
    return res.status(503).json({
      error:
        storage.kind === "unconfigured"
          ? storage.error
          : "Direct upload is required: request a signature from POST /api/upload/sign.",
      code: "storage_unconfigured",
      missing,
    });
  }

  const dir = path.resolve(storage.uploadsDir || path.join(process.cwd(), "uploads"));
  await mkdir(dir, { recursive: true });
  const storedName = `${Date.now()}-${randomBytes(8).toString("hex")}${extensionForMimeType(mimeType)}`;
  const storagePath = path.join(dir, storedName);
  await writeFile(storagePath, buffer);
  await generateImageVariants(storagePath, mimeType);

  let file: typeof uploadedFilesTable.$inferSelect;
  try {
    [file] = await db
      .insert(uploadedFilesTable)
      .values({
        ownerId: userId,
        originalName: fileName.slice(0, 180),
        storagePath,
        mimeType,
        sizeBytes: buffer.byteLength,
        category,
        moderationStatus: initialModerationStatus(mimeType),
      })
      .returning();
    if (!file) throw new Error("upload record was not created");
  } catch (err) {
    await removeLocalFile(storagePath);
    logger.error({ err }, "upload_record_insert_failed");
    return res.status(500).json({ error: "The file was stored but could not be recorded. Please upload it again." });
  }

  const isImage = mimeType.startsWith("image/") && mimeType !== "image/gif";
  return res.status(201).json({
    id: file.id,
    ownerId: file.ownerId,
    originalName: file.originalName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    category: file.category,
    moderationStatus: file.moderationStatus,
    createdAt: file.createdAt,
    url: `/api/file/${file.id}`,
    variants: isImage
      ? Object.fromEntries(IMAGE_VARIANT_WIDTHS.map((w) => [w, `/api/file/${file.id}?w=${w}`]))
      : undefined,
    provider: "local",
  });
}

export const uploadRouter = Router();

const signSchema = z.object({
  filename: z.string().min(1).max(180),
  mimeType: z.string().min(3).max(180),
  sizeBytes: z.number().int().positive().max(MAX_UPLOAD_SIZE),
  category: z.enum(UPLOAD_CATEGORIES).optional(),
});

uploadRouter.post(
  "/sign",
  requireAuth,
  rateLimit({ windowMs: 60_000, max: 60, prefix: "upload-sign" }),
  validateBody(signSchema),
  async (req: any, res: Response) => {
    try {
      const flags = await uploadGateFlags();
      const result = await signUpload(uploadDeps, {
        userId: req.currentUser.id,
        role: req.currentUser.role,
        filename: req.body.filename,
        mimeType: req.body.mimeType,
        sizeBytes: req.body.sizeBytes,
        category: normalizeCategory(req.body.category),
        ...flags,
      });
      return res.status(result.status).json(result.body);
    } catch (err) {
      logger.error({ err }, "upload_sign_failed");
      return res.status(500).json({ error: "Could not start the upload. Please try again." });
    }
  },
);

const finaliseSchema = z.object({
  publicId: z.string().min(1).max(300),
});

uploadRouter.post(
  "/finalise",
  requireAuth,
  rateLimit({ windowMs: 60_000, max: 120, prefix: "upload-finalise" }),
  validateBody(finaliseSchema),
  async (req: any, res: Response) => {
    try {
      const result = await finaliseUpload(uploadDeps, {
        userId: req.currentUser.id,
        publicId: req.body.publicId,
      });
      return res.status(result.status).json(result.body);
    } catch (err) {
      logger.error({ err }, "upload_finalise_failed");
      return res.status(500).json({ error: "Could not finish the upload. Please try again." });
    }
  },
);

uploadRouter.post("/", requireAuth, rateLimit({ windowMs: 60_000, max: 60, prefix: "upload" }), async (req: any, res: Response) => {
  // Byte-carrying uploads exist only for explicit local development.
  // Production (and any Cloudinary-configured deploy) must use
  // sign -> direct-to-Cloudinary -> finalise, so file bytes never
  // transit this API host.
  const storage = resolveStorageConfig();
  if (storage.kind === "unconfigured") {
    logger.error({ missing: storage.missing }, "upload_storage_unconfigured");
    return res.status(503).json({ error: storage.error, code: "storage_unconfigured", missing: storage.missing });
  }
  if (storage.kind !== "local") {
    return res.status(400).json({
      error: "Direct upload is required: request a signature from POST /api/upload/sign, upload to Cloudinary, then POST /api/upload/finalise.",
      code: "direct_upload_required",
    });
  }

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

        return await processLocalUpload({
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
      return await processLocalUpload({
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

/**
 * Headers for serving stored bytes from our origin. Only exact
 * inline-safe types render inline; XML/text/documents/unknown types are
 * attachments with a neutral content type, nosniff and a sandboxed CSP,
 * so script-bearing uploads cannot execute in the API origin.
 */
function applySafeServingHeaders(
  res: Response,
  file: { mimeType: string; originalName: string },
  cacheControl: string,
): void {
  const serving = safeFileServing(file.mimeType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (serving.sandbox) {
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  }
  res.setHeader("Content-Type", serving.contentType);
  res.setHeader(
    "Content-Disposition",
    `${serving.disposition}; filename="${safeDownloadFilename(file.originalName, file.mimeType)}"`,
  );
  res.setHeader("Cache-Control", cacheControl);
}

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

    // Support/moderation/message uploads and files still pending review
    // are not public: ids are sequential, so an unauthenticated GET
    // would let anyone enumerate private/unreviewed attachments.
    const isPrivateFile = isPrivateUpload(file) || file.deliveryType === "authenticated";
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

    // Cloudinary-backed file (new rows carry public_id; legacy rows only
    // a secure_url in storage_path).
    const storage = resolveStorageConfig();
    if (isPrivateFile && file.deliveryType !== "authenticated" && /^https:\/\//i.test(file.storagePath)) {
      // Legacy private file stored as a public Cloudinary object:
      // redirecting would expose its permanent URL, so proxy the bytes
      // (bounded by the old caps) until such rows age out. Only our own
      // Cloudinary objects are proxied, a poisoned storage_path must
      // not turn this into an SSRF fetch of an arbitrary URL.
      if (!parseOwnCloudinaryUrl(
        file.storagePath,
        storage.kind === "cloudinary" ? storage.cloudName : null,
      )) {
        return res.status(502).json({ error: "File is temporarily unavailable." });
      }
      try {
        const upstream = await fetch(file.storagePath, { signal: AbortSignal.timeout(30_000) });
        if (!upstream.ok || !upstream.body) {
          return res.status(502).json({ error: "File is temporarily unavailable." });
        }
        applySafeServingHeaders(res, file, "private, no-store");
        const { Readable } = await import("stream");
        return Readable.fromWeb(upstream.body as any).pipe(res);
      } catch (err) {
        logger.error({ err, fileId: file.id }, "private_file_proxy_failed");
        return res.status(502).json({ error: "File is temporarily unavailable." });
      }
    }
    const legacyCloudinary = !file.publicId ? parseOwnCloudinaryUrl(file.storagePath, null) : null;
    const cloudinaryPublicId = file.publicId ?? legacyCloudinary?.publicId ?? null;
    if (cloudinaryPublicId && storage.kind === "cloudinary") {
      const gateway = createCloudinaryGateway(storage);
      if (isPrivateFile) {
        if (file.deliveryType === "authenticated") {
          // Auth checked above; hand off to a short-lived signed
          // Cloudinary URL. Bytes and Range requests are served by
          // Cloudinary, this API sends only the redirect.
          const format =
            file.format ||
            file.storagePath.match(/\.([A-Za-z0-9]{1,10})(?:\?.*)?$/)?.[1] ||
            "";
          const signedUrl = gateway.privateDownloadUrl(
            cloudinaryPublicId,
            format,
            file.resourceType ?? legacyCloudinary?.resourceType ?? "raw",
          );
          if (!isInlineSafeMimeType(file.mimeType)) {
            // Script-bearing private file: proxy with attachment/safe
            // headers instead of handing the browser a CDN URL whose
            // disposition we do not control.
            try {
              const upstream = await fetch(signedUrl, { signal: AbortSignal.timeout(30_000) });
              if (!upstream.ok || !upstream.body) {
                return res.status(502).json({ error: "File is temporarily unavailable." });
              }
              applySafeServingHeaders(res, file, "private, no-store");
              const { Readable } = await import("stream");
              return Readable.fromWeb(upstream.body as any).pipe(res);
            } catch (err) {
              logger.error({ err, fileId: file.id }, "private_file_proxy_failed");
              return res.status(502).json({ error: "File is temporarily unavailable." });
            }
          }
          res.setHeader("Cache-Control", "private, no-store");
          return res.redirect(302, signedUrl);
        }
        return res.status(502).json({ error: "File is temporarily unavailable." });
      }
      if (!isInlineSafeMimeType(file.mimeType)) {
        // XML/text/document: redirecting to the raw CDN URL would render
        // it inline under Cloudinary's headers. Proxy our own object
        // (bounded by the upload caps) with attachment/safe headers.
        if (!parseOwnCloudinaryUrl(file.storagePath, storage.cloudName)) {
          return res.status(502).json({ error: "File is temporarily unavailable." });
        }
        try {
          const upstream = await fetch(file.storagePath, { signal: AbortSignal.timeout(30_000) });
          if (!upstream.ok || !upstream.body) {
            return res.status(502).json({ error: "File is temporarily unavailable." });
          }
          applySafeServingHeaders(res, file, "public, max-age=86400");
          const length = upstream.headers.get("content-length");
          if (length) res.setHeader("Content-Length", length);
          const { Readable } = await import("stream");
          return Readable.fromWeb(upstream.body as any).pipe(res);
        } catch (err) {
          logger.error({ err, fileId: file.id }, "public_file_proxy_failed");
          return res.status(502).json({ error: "File is temporarily unavailable." });
        }
      }
      // Public: cacheable redirect straight to the CDN; sized variants
      // are Cloudinary transforms, never API-proxied bytes.
      const requestedWidth = req.query.w ? Number(req.query.w) : null;
      res.setHeader("Cache-Control", "public, max-age=86400");
      if (
        requestedWidth !== null &&
        (IMAGE_VARIANT_WIDTHS as readonly number[]).includes(requestedWidth) &&
        file.mimeType.startsWith("image/") &&
        file.mimeType !== "image/gif"
      ) {
        return res.redirect(302, gateway.variantUrl(cloudinaryPublicId, requestedWidth));
      }
      return res.redirect(302, file.storagePath);
    }

    if (/^https:\/\//i.test(file.storagePath)) {
      // External/legacy URL with no Cloudinary identity we can sign for.
      // Non-inline-safe types are not redirected to an uncontrolled
      // origin to render script-bearing content.
      if (isPrivateFile || !isInlineSafeMimeType(file.mimeType)) {
        return res.status(502).json({ error: "File is temporarily unavailable." });
      }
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
        applySafeServingHeaders(
          res,
          { mimeType: "image/webp", originalName: file.originalName },
          isPrivateFile ? "private, no-store" : "public, max-age=31536000, immutable",
        );
        return res.send(data);
      } catch {
        /* fall through to the original */
      }
    }

    try {
      const info = await stat(file.storagePath);
      applySafeServingHeaders(
        res,
        file,
        isPrivateFile ? "private, no-store" : "public, max-age=31536000, immutable",
      );
      // Local dev files stream with HTTP Range support.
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
