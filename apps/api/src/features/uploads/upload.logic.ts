import { z } from "zod";

/**
 * Pure upload validation / storage-configuration logic.
 * Kept free of DB, Express and Cloudinary calls so it is unit-testable
 * with mocked storage (no real files are ever uploaded in tests).
 */

export const MAX_UPLOAD_SIZE = 50 * 1024 * 1024;

export const UPLOAD_CATEGORIES = [
  "general",
  "post",
  "support",
  "profile",
  "moderation",
  "gallery",
  "library",
  "group",
  "ad",
  "message",
  // Ephemeral Spark media and Motion Studio media are distinct upload
  // intents: Spark video must not depend on the Motion flag, and Motion
  // uploads are admin-only while the Studio UI is admin-only.
  "spark",
  "motion",
] as const;
export type UploadCategory = (typeof UPLOAD_CATEGORIES)[number];

export function normalizeCategory(value: unknown): UploadCategory {
  return (UPLOAD_CATEGORIES as readonly string[]).includes(String(value))
    ? (String(value) as UploadCategory)
    : "general";
}

/** Categories whose files must not be publicly readable by sequential id. */
export const PRIVATE_UPLOAD_CATEGORIES: ReadonlySet<string> = new Set([
  "support",
  "moderation",
  // DM attachments: previously absent, so image/PDF/text message files
  // were auto-approved and publicly enumerable via /api/file/<id>, while
  // video/audio/docx stayed pending_review and the recipient got 403.
  "message",
]);

export function isPrivateUpload(file: { category: string; moderationStatus: string }): boolean {
  return PRIVATE_UPLOAD_CATEGORIES.has(file.category) || file.moderationStatus !== "approved";
}

/**
 * Who may read a private upload. Support attachments can contain account /
 * financial details, so they are owner + admin/super_admin only (moderators
 * have no support-inbox access). Moderation files also allow moderators.
 */
export function canAccessPrivateUpload(
  file: { category: string; ownerId: number | null },
  user: { id: number; role: string } | null | undefined,
  opts: { isConversationParticipant?: boolean } = {},
): boolean {
  if (!user) return false;
  if (file.ownerId === user.id) return true;
  // A DM recipient who is a participant of the conversation the file was
  // sent in may open it whatever its type/moderation status; nobody else.
  if (file.category === "message" && opts.isConversationParticipant) return true;
  const staffRoles = file.category === "support"
    ? ["admin", "super_admin"]
    : ["moderator", "admin", "super_admin"];
  return staffRoles.includes(user.role);
}

/**
 * Explicit allowlist. Deliberately NOT `image/*` / `video/*` / `audio/*`:
 * that admitted image/svg+xml (stored XSS when served inline) and any
 * exotic subtype a client cared to claim.
 */
export const ALLOWED_UPLOAD_MIME_TYPES: ReadonlySet<string> = new Set([
  // Images (no SVG)
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  // Video
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-m4v",
  "video/ogg",
  // Audio
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/ogg",
  "audio/webm",
  "audio/mp4",
  "audio/x-m4a",
  "audio/flac",
  // Documents / text
  "application/pdf",
  "text/plain",
  "text/csv",
  "text/markdown",
  "application/json",
  "application/xml",
  "text/xml",
  "application/rtf",
  "text/rtf",
  "application/epub+zip",
  "application/zip",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
]);

export function normalizeMimeType(value: unknown): string {
  return String(value ?? "").split(";")[0].trim().toLowerCase();
}

export function isAllowedUploadMimeType(mimeType: string): boolean {
  return ALLOWED_UPLOAD_MIME_TYPES.has(normalizeMimeType(mimeType));
}

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
  "video/x-m4v": ".m4v",
  "video/ogg": ".ogv",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/ogg": ".ogg",
  "audio/webm": ".webm",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/flac": ".flac",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "text/csv": ".csv",
  "text/markdown": ".md",
  "application/json": ".json",
  "application/xml": ".xml",
  "text/xml": ".xml",
  "application/rtf": ".rtf",
  "text/rtf": ".rtf",
  "application/epub+zip": ".epub",
  "application/zip": ".zip",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "application/vnd.oasis.opendocument.text": ".odt",
  "application/vnd.oasis.opendocument.spreadsheet": ".ods",
  "application/vnd.oasis.opendocument.presentation": ".odp",
};

/** Extension is derived from the validated MIME type, never the client filename. */
export function extensionForMimeType(mimeType: string): string {
  return EXTENSION_BY_MIME[normalizeMimeType(mimeType)] ?? ".bin";
}

function startsWithBytes(buffer: Buffer, bytes: number[], offset = 0): boolean {
  if (buffer.byteLength < offset + bytes.length) return false;
  return bytes.every((byte, index) => buffer[offset + index] === byte);
}

function asciiAt(buffer: Buffer, offset: number, length: number): string {
  return buffer.subarray(offset, offset + length).toString("ascii");
}

/**
 * Magic-byte check for raster images: a file claiming to be a PNG/JPEG/etc.
 * must actually start with that format's signature. This stops HTML/SVG
 * being stored and later served as an "image".
 */
export function imageSignatureMatches(mimeType: string, buffer: Buffer): boolean {
  switch (normalizeMimeType(mimeType)) {
    case "image/png":
      return startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return startsWithBytes(buffer, [0xff, 0xd8, 0xff]);
    case "image/gif":
      return asciiAt(buffer, 0, 6) === "GIF87a" || asciiAt(buffer, 0, 6) === "GIF89a";
    case "image/webp":
      return asciiAt(buffer, 0, 4) === "RIFF" && asciiAt(buffer, 8, 4) === "WEBP";
    case "image/avif":
      return asciiAt(buffer, 4, 4) === "ftyp" && /^(avif|avis|mif1|msf1)/.test(asciiAt(buffer, 8, 4));
    case "image/bmp":
      return asciiAt(buffer, 0, 2) === "BM";
    default:
      return true;
  }
}

export type UploadValidation =
  | { ok: true; mimeType: string }
  | { ok: false; status: number; error: string };

const MB = 1024 * 1024;
/** Per-type/category size caps (free-tier storage protection). Video
 * keeps the full 50MB; images/documents/profile media are far smaller
 * in practice and variants are served anyway. */
export const SPARK_VIDEO_MAX_BYTES = 25 * 1024 * 1024;
export const SPARK_MAX_ATTACHMENTS = 4;

export function maxUploadBytes(mimeType: string, category?: string): number {
  if (category === "spark" && mimeType.startsWith("video/")) return SPARK_VIDEO_MAX_BYTES;
  if (category === "profile" || category === "group") return 5 * MB;
  if (category === "support" || category === "ad") return 10 * MB;
  if (mimeType.startsWith("image/")) return 15 * MB;
  if (mimeType.startsWith("audio/")) return 25 * MB;
  if (mimeType.startsWith("video/")) return MAX_UPLOAD_SIZE;
  return 20 * MB;
}

export function validateUpload(input: {
  mimeType: unknown;
  byteLength: number;
  buffer?: Buffer;
  category?: string;
}): UploadValidation {
  const mimeType = normalizeMimeType(input.mimeType);
  if (!isAllowedUploadMimeType(mimeType)) {
    return {
      ok: false,
      status: 400,
      error: `File type "${mimeType || "unknown"}" is not allowed. Allowed: images (JPEG, PNG, GIF, WebP, AVIF), video (MP4, MOV, WebM), audio, PDF and common documents.`,
    };
  }
  if (!Number.isFinite(input.byteLength) || input.byteLength <= 0) {
    return { ok: false, status: 400, error: "The uploaded file is empty." };
  }
  const cap = maxUploadBytes(mimeType, input.category);
  if (input.byteLength > cap) {
    return { ok: false, status: 413, error: `File exceeds the ${Math.round(cap / MB)}MB limit for this type.` };
  }
  if (input.buffer && mimeType.startsWith("image/") && !imageSignatureMatches(mimeType, input.buffer)) {
    return {
      ok: false,
      status: 400,
      error: "The file contents do not match its declared image type. Please upload a valid image.",
    };
  }
  return { ok: true, mimeType };
}


export type UploadGateResult =
  | { ok: true }
  | { ok: false; status: number; error: string; feature?: string };

/**
 * Server-side feature/role gate for an upload, matching the UI surfaces:
 * - category "spark": governed by quick_posts_enabled (Sparks), never by
 *   motion_enabled; video is capped at 25MB by maxUploadBytes. Any member
 *   may upload Spark media while Sparks are on.
 * - category "motion" and every other public-posting category's video:
 *   Motion Studio is admin-only in the UI, so video requires
 *   motion_enabled AND admin/super_admin on the server too. A regular
 *   member cannot bypass the Studio gate via category "post".
 * - category "message" video: a DM attachment is not Motion Studio; it
 *   keeps the previous motion_enabled gate for any member (private,
 *   pending-review storage) and is not admin-gated.
 * - category "support" video: private evidence for a support ticket,
 *   capped at 10MB, exempt from Motion so users can report abuse.
 * - category "gallery": governed by gallery_enabled for every file type,
 *   so turning Gallery off also stops new gallery uploads.
 */
export function uploadGate(input: {
  category: string;
  mimeType: string;
  role?: string | null;
  motionEnabled: boolean;
  quickPostsEnabled: boolean;
  galleryEnabled: boolean;
}): UploadGateResult {
  const isAdmin = input.role === "admin" || input.role === "super_admin";
  if (input.category === "spark") {
    return input.quickPostsEnabled
      ? { ok: true }
      : { ok: false, status: 403, error: "feature_disabled", feature: "quick_posts_enabled" };
  }
  if (input.category === "gallery" && !input.galleryEnabled) {
    return { ok: false, status: 403, error: "feature_disabled", feature: "gallery_enabled" };
  }
  if (!input.mimeType.startsWith("video/")) {
    if (input.category === "motion") {
      if (!input.motionEnabled) return { ok: false, status: 403, error: "feature_disabled", feature: "motion_enabled" };
      if (!isAdmin) return { ok: false, status: 403, error: "Motion Studio is admin-only while it is in testing." };
    }
    return { ok: true };
  }
  if (input.category === "support") return { ok: true };
  if (!input.motionEnabled) {
    return { ok: false, status: 403, error: "feature_disabled", feature: "motion_enabled" };
  }
  if (input.category === "message") return { ok: true };
  if (!isAdmin) {
    return { ok: false, status: 403, error: "Motion Studio is admin-only while it is in testing." };
  }
  return { ok: true };
}

export interface SparkAttachment {
  url: string;
  mimeType: string;
  filename?: string;
  sizeBytes?: number;
}

/** Parse the posts.attachments JSON column defensively (legacy rows vary). */
export function parsePostAttachments(value: unknown): SparkAttachment[] {
  let raw: unknown = value;
  if (typeof value === "string") {
    try { raw = JSON.parse(value); } catch { return []; }
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((a): a is Record<string, unknown> => !!a && typeof a === "object")
    .map((a) => ({
      url: typeof a.url === "string" ? a.url : "",
      mimeType: typeof a.mimeType === "string" ? a.mimeType : "application/octet-stream",
      filename: typeof a.filename === "string" ? a.filename : undefined,
      sizeBytes: typeof a.sizeBytes === "number" ? a.sizeBytes : undefined,
    }))
    .filter((a) => a.url.length > 0)
    .slice(0, 20);
}

/**
 * The displayable media for a Spark: its cover image if set, otherwise the
 * first image/video attachment. SparksNew stores media only in
 * attachments, so reading imageUrl alone showed text-only Sparks.
 */
export function sparkMediaUrl(imageUrl: string | null | undefined, attachments: SparkAttachment[]): string | null {
  if (imageUrl) return imageUrl;
  const media = attachments.find((a) => a.mimeType.startsWith("image/") || a.mimeType.startsWith("video/"));
  return media?.url ?? null;
}

/** Validate Spark attachment count / video size at post creation. */
export function validateSparkAttachments(attachments: SparkAttachment[]): UploadGateResult {
  if (attachments.length > SPARK_MAX_ATTACHMENTS) {
    return { ok: false, status: 400, error: `A Spark can have at most ${SPARK_MAX_ATTACHMENTS} attachments.` };
  }
  for (const a of attachments) {
    if (a.mimeType.startsWith("video/") && typeof a.sizeBytes === "number" && a.sizeBytes > SPARK_VIDEO_MAX_BYTES) {
      return { ok: false, status: 413, error: "Spark video exceeds the 25MB limit." };
    }
  }
  return { ok: true };
}

// ─── Storage configuration ────────────────────────────────────────────────────

export const CLOUDINARY_ENV_VARS = [
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
] as const;

export type StorageConfig =
  | { kind: "cloudinary"; cloudName: string; apiKey: string; apiSecret: string }
  | { kind: "local"; uploadsDir: string | null }
  | { kind: "unconfigured"; missing: string[]; error: string };

function envValue(env: NodeJS.ProcessEnv, name: string): string {
  return (env[name] ?? "").trim();
}

export function isEphemeralProduction(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.NODE_ENV === "production" ||
    Boolean(env.RENDER) ||
    Boolean(env.RAILWAY_ENVIRONMENT_NAME)
  );
}

/**
 * Decide where an upload goes. Fails loudly (never pretends success):
 * - All three Cloudinary vars set  -> Cloudinary (every file type).
 * - Some but not all set           -> unconfigured, naming the missing vars
 *                                     (partial config is an operator error,
 *                                     not a reason to silently use local disk).
 * - None set + UPLOADS_DIR         -> local persistent volume.
 * - None set + production          -> unconfigured (ephemeral disk would lose
 *                                     files on restart/redeploy).
 * - None set + development         -> local ./uploads.
 */
export function resolveStorageConfig(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const values = CLOUDINARY_ENV_VARS.map((name) => envValue(env, name));
  const present = values.filter(Boolean).length;
  const uploadsDir = envValue(env, "UPLOADS_DIR") || null;

  if (present === CLOUDINARY_ENV_VARS.length) {
    return {
      kind: "cloudinary",
      cloudName: values[0],
      apiKey: values[1],
      apiSecret: values[2],
    };
  }
  if (present > 0) {
    const missing = CLOUDINARY_ENV_VARS.filter((_, index) => !values[index]);
    return {
      kind: "unconfigured",
      missing: [...missing],
      error: `Durable file storage is not configured: ${missing.join(", ")} ${
        missing.length === 1 ? "is" : "are"
      } missing. Set ${CLOUDINARY_ENV_VARS.join(", ")} on the API service (or set UPLOADS_DIR to a persistent volume and remove the partial Cloudinary variables).`,
    };
  }
  if (uploadsDir) return { kind: "local", uploadsDir };
  if (isEphemeralProduction(env)) {
    return {
      kind: "unconfigured",
      missing: [...CLOUDINARY_ENV_VARS],
      error: `Durable file storage is not configured. Set ${CLOUDINARY_ENV_VARS.join(", ")} on the API service, or set UPLOADS_DIR to a persistent mounted volume.`,
    };
  }
  return { kind: "local", uploadsDir: null };
}

export function cloudinaryResourceType(mimeType: string): "image" | "video" | "raw" {
  const normalized = normalizeMimeType(mimeType);
  if (normalized.startsWith("image/")) return "image";
  // Cloudinary serves audio through the video resource type.
  if (normalized.startsWith("video/") || normalized.startsWith("audio/")) return "video";
  return "raw";
}

// ─── Media URLs persisted on records ─────────────────────────────────────────

/**
 * A media URL saved to a record (avatarUrl, imageUrl, attachments[].url, …)
 * must be an http(s) URL or one of our own uploaded-file paths. Relative
 * `/api/file/<id>` URLs are valid: local-storage uploads return them, and
 * rejecting them (plain z.string().url()) broke post/library creation
 * whenever the web app had no absolute API origin baked in.
 * Empty, data:, blob: and javascript: URLs are never valid.
 */
export function isValidMediaUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (/^\/api\/file\/\d+(?:\?w=\d+)?$/.test(trimmed)) return true;
  if (/^\/uploads\/[A-Za-z0-9._-]+$/.test(trimmed)) return true;
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export const mediaUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine(isValidMediaUrl, "Must be an uploaded file URL or an http(s) URL");

/** Optional/nullable media field where "" means "clear it" (Settings forms). */
export const optionalMediaUrlSchema = z
  .union([mediaUrlSchema, z.literal(""), z.null()])
  .optional()
  .transform((value) => (value === "" ? null : value));

/** Extract our uploaded-file id from a relative or absolute /api/file/<id> URL. */
export function uploadedFileIdFromUrl(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/\/api\/file\/(\d+)(?:[?#].*)?$/);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export const attachmentSchema = z.object({
  url: mediaUrlSchema,
  mimeType: z
    .string()
    .trim()
    .max(180)
    .refine((value) => isAllowedUploadMimeType(value), "Attachment file type is not allowed"),
  filename: z.string().max(200).optional(),
  sizeBytes: z.number().int().nonnegative().max(MAX_UPLOAD_SIZE).optional(),
});

export const attachmentsSchema = z.array(attachmentSchema).max(20);

export type AttachmentInput = z.infer<typeof attachmentSchema>;
