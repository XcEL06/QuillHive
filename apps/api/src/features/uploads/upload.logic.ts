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
 * Local disk is a development-only escape hatch: it needs BOTH a
 * non-production environment AND the explicit ALLOW_LOCAL_UPLOADS=true
 * flag. File bytes must never transit (or land on) the API host in
 * production, UPLOADS_DIR no longer rescues a production deploy, it
 * just names the dev directory when the flag is on.
 */
export function isLocalUploadAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return !isEphemeralProduction(env) && envValue(env, "ALLOW_LOCAL_UPLOADS") === "true";
}

/**
 * Decide where an upload goes. Fails loudly (never pretends success):
 * - All three Cloudinary vars set  -> Cloudinary signed direct upload.
 * - Some but not all set           -> unconfigured, naming the missing vars
 *                                     (partial config is an operator error,
 *                                     not a reason to silently use local disk).
 * - None set + dev + explicit flag -> local disk (multer path, dev only).
 * - Otherwise (incl. production with UPLOADS_DIR) -> unconfigured 503.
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
      error: `File storage is not configured: ${missing.join(", ")} ${
        missing.length === 1 ? "is" : "are"
      } missing. Set ${CLOUDINARY_ENV_VARS.join(", ")} on the API service. Uploads are unavailable until storage is configured.`,
    };
  }
  if (isLocalUploadAllowed(env)) return { kind: "local", uploadsDir };
  return {
    kind: "unconfigured",
    missing: [...CLOUDINARY_ENV_VARS],
    error: `File storage is not configured. Set ${CLOUDINARY_ENV_VARS.join(", ")} on the API service. Uploads are unavailable until storage is configured.`,
  };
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

// ─── Signed direct uploads ────────────────────────────────────────────────────

/** How long a signed upload intent (and its signature) stays usable. */
export const UPLOAD_INTENT_TTL_MS = 15 * 60_000;
/** How long a private signed delivery URL stays usable. */
export const PRIVATE_DELIVERY_TTL_SECONDS = 5 * 60;

export type CloudinaryResourceType = "image" | "video" | "raw";
export type DeliveryType = "upload" | "authenticated";

/**
 * Moderation status a fresh upload starts in. Images, plain text and PDF
 * are auto-approved; video/audio/documents wait for review and stay
 * private (authenticated delivery) until approved.
 */
export function initialModerationStatus(mimeType: string): "approved" | "pending_review" {
  const mime = normalizeMimeType(mimeType);
  return mime.startsWith("image/") || mime.startsWith("text/") || mime === "application/pdf"
    ? "approved"
    : "pending_review";
}

/**
 * Private files are stored with Cloudinary type "authenticated" so no
 * permanent public URL exists for them: support/moderation/message
 * categories, plus anything pending review (video/audio/docs).
 */
export function deliveryTypeFor(category: string, mimeType: string): DeliveryType {
  return PRIVATE_UPLOAD_CATEGORIES.has(category) || initialModerationStatus(mimeType) !== "approved"
    ? "authenticated"
    : "upload";
}

const FORMAT_BY_MIME: Record<string, string[]> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "image/gif": ["gif"],
  "image/webp": ["webp"],
  "image/avif": ["avif"],
  "image/bmp": ["bmp"],
  "video/mp4": ["mp4"],
  "video/quicktime": ["mov"],
  "video/webm": ["webm"],
  "video/x-m4v": ["m4v"],
  "video/ogg": ["ogv", "ogg"],
  "audio/mpeg": ["mp3"],
  "audio/mp3": ["mp3"],
  "audio/wav": ["wav"],
  "audio/x-wav": ["wav"],
  "audio/ogg": ["ogg"],
  "audio/webm": ["webm"],
  "audio/mp4": ["m4a"],
  "audio/x-m4a": ["m4a"],
  "audio/flac": ["flac"],
  "application/pdf": ["pdf"],
  "text/plain": ["txt"],
  "text/csv": ["csv"],
  "text/markdown": ["md"],
  "application/json": ["json"],
  "application/xml": ["xml"],
  "text/xml": ["xml"],
  "application/rtf": ["rtf"],
  "text/rtf": ["rtf"],
  "application/epub+zip": ["epub"],
  "application/zip": ["zip"],
  "application/msword": ["doc"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ["docx"],
  "application/vnd.ms-excel": ["xls"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ["xlsx"],
  "application/vnd.ms-powerpoint": ["ppt"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ["pptx"],
  "application/vnd.oasis.opendocument.text": ["odt"],
  "application/vnd.oasis.opendocument.spreadsheet": ["ods"],
  "application/vnd.oasis.opendocument.presentation": ["odp"],
};

/**
 * Cloudinary `allowed_formats` bound into the signature, derived from the
 * declared MIME type, the client cannot widen it without invalidating
 * the signature, and finalise re-checks the stored format against it.
 */
export function allowedFormatsForMime(mimeType: string): string[] {
  return FORMAT_BY_MIME[normalizeMimeType(mimeType)] ?? [];
}

/** Folder every direct upload is bound to, per category. */
export function uploadFolder(category: string): string {
  return `quillhive/${category}`;
}

/**
 * The exact parameter set signed for a direct upload. Everything the
 * client must send is bound here: server-generated public_id, folder,
 * delivery type and allowed formats. `overwrite:false` stops a second
 * upload reusing the signature from replacing verified bytes.
 */
export function directUploadParams(input: {
  /** Random token; Cloudinary stores it as <folder>/<token>. */
  publicIdToken: string;
  category: string;
  mimeType: string;
  timestampSeconds: number;
}): Record<string, string | number | boolean> {
  return {
    allowed_formats: allowedFormatsForMime(input.mimeType).join(","),
    folder: uploadFolder(input.category),
    overwrite: false,
    public_id: input.publicIdToken,
    timestamp: input.timestampSeconds,
    type: deliveryTypeFor(input.category, input.mimeType),
  };
}

export interface CloudinaryResourceInfo {
  public_id?: string;
  format?: string;
  bytes?: number;
  resource_type?: string;
  type?: string;
  secure_url?: string;
}

export type FinaliseVerification =
  | { ok: true; format: string; bytes: number; secureUrl: string }
  | { ok: false; status: number; error: string; destroy: boolean };

/**
 * Verify what actually landed in Cloudinary against the reserved intent
 * before the file becomes usable. Anything mismatched (oversize beyond
 * the declared size or category cap, wrong format/type) is destroyed,
 * never quarantined into a usable record.
 */
export function verifyFinalisedResource(
  intent: {
    publicId: string;
    category: string;
    mimeType: string;
    declaredSizeBytes: number;
    resourceType: string;
    deliveryType: string;
    allowedFormats: string;
  },
  resource: CloudinaryResourceInfo,
): FinaliseVerification {
  const reject = (status: number, error: string): FinaliseVerification => ({
    ok: false,
    status,
    error,
    destroy: true,
  });
  if (!resource || resource.public_id !== intent.publicId) {
    return reject(400, "The uploaded file does not match this upload. Please upload it again.");
  }
  if (resource.resource_type !== intent.resourceType || resource.type !== intent.deliveryType) {
    return reject(400, "The uploaded file type does not match this upload. Please upload it again.");
  }
  const format = String(resource.format ?? "").toLowerCase();
  const allowed = intent.allowedFormats.split(",").map((f) => f.trim().toLowerCase()).filter(Boolean);
  // Raw resources may report no format when the public_id carries none;
  // the signed allowed_formats already constrained the upload itself.
  if (format && allowed.length > 0 && !allowed.includes(format)) {
    return reject(400, `File format "${format}" is not allowed for this upload.`);
  }
  const bytes = Number(resource.bytes);
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return reject(400, "The uploaded file is empty. Please upload it again.");
  }
  const cap = maxUploadBytes(intent.mimeType, intent.category);
  if (bytes > cap) {
    return reject(413, `File exceeds the ${Math.round(cap / MB)}MB limit for this type.`);
  }
  if (bytes > intent.declaredSizeBytes) {
    return reject(413, "The uploaded file is larger than declared. Please upload it again.");
  }
  if (!resource.secure_url) {
    return reject(502, "File storage returned no URL. Please upload it again.");
  }
  return { ok: true, format: format || allowed[0] || "", bytes, secureUrl: resource.secure_url };
}

/** Daily quota decision, counting finalised files + live reservations. */
export function quotaExceeded(input: {
  finalisedCount: number;
  finalisedBytes: number;
  reservedCount: number;
  reservedBytes: number;
  newBytes: number;
  maxFiles: number;
  maxBytes: number;
}): boolean {
  const count = input.finalisedCount + input.reservedCount;
  const bytes = input.finalisedBytes + input.reservedBytes;
  return count >= input.maxFiles || bytes + input.newBytes > input.maxBytes;
}

const CLOUDINARY_TRANSFORM_SEGMENT =
  /^(?:[a-z]{1,3}_[^,/]+)(?:,[a-z]{1,3}_[^,/]+)*$/;

/**
 * Parse a Cloudinary delivery URL. Returns the public_id only when the
 * URL belongs to OUR cloud (configured cloud name), or, when no cloud
 * is configured, when it sits under our quillhive/ folder. This closes
 * the hole where a URL variant (transform/version segments) of someone
 * else's upload, or a never-recorded object in our cloud, passed the
 * ownership check as a "plain external URL".
 */
export function parseOwnCloudinaryUrl(
  value: unknown,
  cloudName?: string | null,
): { publicId: string; resourceType: string; deliveryType: string } | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.hostname !== "res.cloudinary.com") return null;
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  // /<cloud>/<resource_type>/<type>/[transforms/][v123/]<public_id>[.<format>]
  if (parts.length < 4) return null;
  const [cloud, resourceType, deliveryType, ...rest] = parts;
  if (cloudName) {
    if (cloud !== cloudName) return null;
  }
  if (!["image", "video", "raw"].includes(resourceType)) return null;
  if (!["upload", "authenticated", "private"].includes(deliveryType)) return null;
  const segments = [...rest];
  while (
    segments.length > 1 &&
    (CLOUDINARY_TRANSFORM_SEGMENT.test(segments[0]) || /^v\d+$/.test(segments[0]) || /^s--[^/]+--$/.test(segments[0]))
  ) {
    segments.shift();
  }
  if (segments.length === 0) return null;
  const joined = segments.join("/");
  const publicId = joined.replace(/\.[A-Za-z0-9]{1,10}$/, "");
  if (!publicId) return null;
  if (!cloudName && !publicId.startsWith("quillhive/")) return null;
  return { publicId, resourceType, deliveryType };
}

// ─── Safe file serving ────────────────────────────────────────────────────────

/**
 * Types that may be served inline from our origin. Everything else,
 * XML (XHTML/SVG/XSLT can carry script), text/* (HTML sniffing),
 * JSON, RTF, office documents, archives, and any legacy/unknown type
 * such as image/svg+xml, is download-only. Inline is an exact
 * allowlist, never a prefix: "image/" admitted SVG, "text/" admitted
 * text/xml.
 */
export const INLINE_SAFE_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-m4v",
  "video/ogg",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/ogg",
  "audio/webm",
  "audio/mp4",
  "audio/x-m4a",
  "audio/flac",
  "application/pdf",
]);

export function isInlineSafeMimeType(mimeType: string): boolean {
  return INLINE_SAFE_MIME_TYPES.has(normalizeMimeType(mimeType));
}

/** Script-bearing / sniffable types that must never render inline. */
export function isScriptBearingMimeType(mimeType: string): boolean {
  const mime = normalizeMimeType(mimeType);
  return (
    mime.startsWith("text/") ||
    mime === "application/xml" ||
    mime === "application/json" ||
    mime === "application/rtf" ||
    mime === "image/svg+xml" ||
    mime.endsWith("+xml")
  );
}

export interface SafeFileServing {
  contentType: string;
  disposition: "inline" | "attachment";
  /** Send Content-Security-Policy: sandbox (not for PDF/media players). */
  sandbox: boolean;
}

export function safeFileServing(mimeType: string): SafeFileServing {
  const mime = normalizeMimeType(mimeType);
  if (INLINE_SAFE_MIME_TYPES.has(mime)) {
    return {
      contentType: mime,
      disposition: "inline",
      sandbox: mime.startsWith("image/"),
    };
  }
  // Download-only with a neutral type: even if a client ignores
  // Content-Disposition, nosniff + octet-stream + sandbox leave no
  // script execution path in our origin.
  return { contentType: "application/octet-stream", disposition: "attachment", sandbox: true };
}

/**
 * Download filename derived from the validated MIME type, never the
 * client-supplied name's extension: a "photo.html" text upload must not
 * land on disk as an HTML file.
 */
export function safeDownloadFilename(originalName: string, mimeType: string): string {
  const extension = extensionForMimeType(mimeType);
  const base = String(originalName ?? "")
    .replace(/["\r\n/\\]/g, "")
    .replace(/\.[A-Za-z0-9]{1,10}$/, "")
    .trim()
    .slice(0, 120);
  return `${base || "file"}${extension}`;
}
