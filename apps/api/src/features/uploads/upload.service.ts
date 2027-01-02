import { randomBytes } from "crypto";
import { logger } from "../../lib/logger";
import type { CloudinaryGateway } from "./upload.cloudinary";
import {
  PRIVATE_UPLOAD_CATEGORIES,
  UPLOAD_INTENT_TTL_MS,
  allowedFormatsForMime,
  cloudinaryResourceType,
  deliveryTypeFor,
  directUploadParams,
  initialModerationStatus,
  isInlineSafeMimeType,
  maxUploadBytes,
  resolveStorageConfig,
  uploadFolder,
  uploadGate,
  validateUpload,
  verifyFinalisedResource,
  type StorageConfig,
  type UploadCategory,
} from "./upload.logic";

export interface UploadIntentRow {
  id: number;
  ownerId: number;
  publicId: string;
  category: string;
  mimeType: string;
  declaredSizeBytes: number;
  originalName: string;
  resourceType: string;
  deliveryType: string;
  allowedFormats: string;
  status: string;
  uploadedFileId: number | null;
  expiresAt: Date;
  createdAt: Date;
}

export interface UploadedFileRow {
  id: number;
  ownerId: number | null;
  originalName: string;
  storagePath: string;
  mimeType: string;
  sizeBytes: number;
  category: string;
  moderationStatus: string;
  publicId: string | null;
  resourceType: string | null;
  deliveryType: string;
  format: string | null;
  status: string;
  createdAt: Date;
}

export interface NewIntent {
  ownerId: number;
  publicId: string;
  category: string;
  mimeType: string;
  declaredSizeBytes: number;
  originalName: string;
  resourceType: string;
  deliveryType: string;
  allowedFormats: string;
  expiresAt: Date;
}

export interface NewFile {
  ownerId: number;
  originalName: string;
  storagePath: string;
  mimeType: string;
  sizeBytes: number;
  category: string;
  moderationStatus: string;
  publicId: string;
  resourceType: string;
  deliveryType: string;
  format: string;
  status: string;
}

/**
 * Persistence seam. The drizzle implementation reserves quota inside a
 * transaction under a per-user advisory lock; tests use an in-memory fake.
 */
export interface UploadStore {
  reserveIntent(
    intent: NewIntent,
    quota: { maxFiles: number; maxBytes: number; since: Date; now: Date },
  ): Promise<{ ok: true; intent: UploadIntentRow } | { ok: false; reason: "quota" }>;
  getIntentByPublicId(publicId: string): Promise<UploadIntentRow | null>;
  getFileById(id: number): Promise<UploadedFileRow | null>;
  /** Insert the verified file + mark the intent finalised, atomically and idempotently. */
  finaliseIntent(intent: UploadIntentRow, file: NewFile): Promise<UploadedFileRow>;
  markIntentStatus(intentId: number, status: "rejected" | "expired"): Promise<void>;
  listExpiredReserved(now: Date, limit: number): Promise<UploadIntentRow[]>;
}

export interface UploadDeps {
  store: UploadStore;
  gateway: (config: { cloudName: string; apiKey: string; apiSecret: string }) => CloudinaryGateway;
  storage?: StorageConfig;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}

export type ServiceResult<T> =
  | { ok: true; status: number; body: T }
  | { ok: false; status: number; body: { error: string; code?: string; missing?: string[]; feature?: string } };

function fail<T>(
  status: number,
  error: string,
  extra: { code?: string; missing?: string[]; feature?: string } = {},
): ServiceResult<T> {
  return { ok: false, status, body: { error, ...extra } };
}

export interface SignUploadInput {
  userId: number;
  role?: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  category: UploadCategory;
  motionEnabled: boolean;
  quickPostsEnabled: boolean;
  galleryEnabled: boolean;
}

/**
 * Step 1 of a direct upload: validate + gate exactly like the old
 * byte-proxying endpoint, reserve daily quota against an intent row,
 * and return a short-lived signature bound to a server-generated
 * public_id. No file bytes touch this API.
 */
export async function signUpload(
  deps: UploadDeps,
  input: SignUploadInput,
): Promise<ServiceResult<Record<string, unknown>>> {
  const validation = validateUpload({
    mimeType: input.mimeType,
    byteLength: input.sizeBytes,
    category: input.category,
  });
  if (!validation.ok) return fail(validation.status, validation.error);
  const mimeType = validation.mimeType;

  const gate = uploadGate({
    category: input.category,
    mimeType,
    role: input.role,
    motionEnabled: input.motionEnabled,
    quickPostsEnabled: input.quickPostsEnabled,
    galleryEnabled: input.galleryEnabled,
  });
  if (!gate.ok) return fail(gate.status, gate.error, gate.feature ? { feature: gate.feature } : {});

  const env = deps.env ?? process.env;
  const storage = deps.storage ?? resolveStorageConfig(env);
  if (storage.kind === "unconfigured") {
    logger.error({ missing: storage.missing }, "upload_storage_unconfigured");
    return fail(503, storage.error, { code: "storage_unconfigured", missing: storage.missing });
  }
  if (storage.kind === "local") {
    // Development only (explicit flag, never production): the web client
    // falls back to the multipart endpoint, which re-validates everything.
    return { ok: true, status: 200, body: { mode: "local", maxBytes: maxUploadBytes(mimeType, input.category) } };
  }

  const now = deps.now?.() ?? new Date();
  const token = randomBytes(16).toString("hex");
  const publicId = `${uploadFolder(input.category)}/${token}`;
  const resourceType = cloudinaryResourceType(mimeType);
  const deliveryType = deliveryTypeFor(input.category, mimeType);
  const expiresAt = new Date(now.getTime() + UPLOAD_INTENT_TTL_MS);

  const maxFiles = Number.parseInt(env.UPLOAD_DAILY_MAX_FILES ?? "100", 10);
  const maxBytes = Number.parseInt(env.UPLOAD_DAILY_MAX_BYTES ?? String(500 * 1024 * 1024), 10);
  const reserved = await deps.store.reserveIntent(
    {
      ownerId: input.userId,
      publicId,
      category: input.category,
      mimeType,
      declaredSizeBytes: input.sizeBytes,
      originalName: input.filename.slice(0, 180),
      resourceType,
      deliveryType,
      allowedFormats: allowedFormatsForMime(mimeType).join(","),
      expiresAt,
    },
    { maxFiles, maxBytes, since: new Date(now.getTime() - 24 * 60 * 60_000), now },
  );
  if (!reserved.ok) {
    return fail(429, "Daily upload quota reached. Please try again tomorrow.", {
      code: "upload_quota_exceeded",
    });
  }

  const params = directUploadParams({
    publicIdToken: token,
    category: input.category,
    mimeType,
    timestampSeconds: Math.floor(now.getTime() / 1000),
  });
  const signature = deps.gateway(storage).signParams(params);

  return {
    ok: true,
    status: 201,
    body: {
      mode: "cloudinary",
      intentId: reserved.intent.id,
      publicId,
      resourceType,
      deliveryType,
      cloudName: storage.cloudName,
      apiKey: storage.apiKey,
      uploadUrl: `https://api.cloudinary.com/v1_1/${storage.cloudName}/${resourceType}/upload`,
      // Exact form fields the client must send with the file; changing
      // any of them invalidates the signature.
      params: { ...params, api_key: storage.apiKey, signature },
      maxBytes: maxUploadBytes(mimeType, input.category),
      expiresAt: expiresAt.toISOString(),
    },
  };
}

function fileResponseBody(
  file: UploadedFileRow,
  gateway: CloudinaryGateway | null,
): Record<string, unknown> {
  const isPrivate =
    PRIVATE_UPLOAD_CATEGORIES.has(file.category) ||
    file.moderationStatus !== "approved" ||
    file.deliveryType === "authenticated";
  const isImage = file.mimeType.startsWith("image/") && file.mimeType !== "image/gif";
  const variants =
    !isPrivate && isImage && file.publicId && gateway
      ? {
          400: gateway.variantUrl(file.publicId, 400),
          800: gateway.variantUrl(file.publicId, 800),
          1600: gateway.variantUrl(file.publicId, 1600),
        }
      : undefined;
  return {
    id: file.id,
    ownerId: file.ownerId,
    originalName: file.originalName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    category: file.category,
    moderationStatus: file.moderationStatus,
    createdAt: file.createdAt,
    // Private files never expose a permanent Cloudinary URL; the
    // auth-checked /api/file/<id> endpoint redirects to a short-lived
    // signed URL instead. Non-inline-safe types (XML/text/documents)
    // also go through /api/file/<id> so they are served as attachments
    // with safe headers, never as a raw CDN URL that renders inline.
    url: isPrivate || !isInlineSafeMimeType(file.mimeType)
      ? `/api/file/${file.id}`
      : file.storagePath,
    variants,
    provider: "cloudinary",
  };
}

/**
 * Step 2: the client reports the direct upload finished. The object is
 * verified through the Cloudinary Admin API (format/bytes/resource_type/
 * type) before any usable record exists; mismatches are destroyed.
 * Idempotent: finalising twice returns the same file.
 */
export async function finaliseUpload(
  deps: UploadDeps,
  input: { userId: number; publicId: string },
): Promise<ServiceResult<Record<string, unknown>>> {
  const env = deps.env ?? process.env;
  const storage = deps.storage ?? resolveStorageConfig(env);
  if (storage.kind === "unconfigured") {
    return fail(503, storage.error, { code: "storage_unconfigured", missing: storage.missing });
  }
  if (storage.kind !== "cloudinary") {
    return fail(400, "Direct upload finalisation is not available with local storage.");
  }
  const gateway = deps.gateway(storage);
  const now = deps.now?.() ?? new Date();

  const intent = await deps.store.getIntentByPublicId(input.publicId);
  if (!intent || intent.ownerId !== input.userId) {
    return fail(404, "Upload not found. Please upload the file again.");
  }
  if (intent.status === "finalised" && intent.uploadedFileId) {
    const existing = await deps.store.getFileById(intent.uploadedFileId);
    if (existing) return { ok: true, status: 200, body: fileResponseBody(existing, gateway) };
  }
  if (intent.status === "rejected" || intent.status === "expired") {
    return fail(410, "This upload is no longer valid. Please upload the file again.", {
      code: "upload_intent_closed",
    });
  }
  if (intent.expiresAt.getTime() <= now.getTime()) {
    await gateway.destroy(intent.publicId, intent.resourceType, intent.deliveryType);
    await deps.store.markIntentStatus(intent.id, "expired");
    return fail(410, "This upload expired before it finished. Please upload the file again.", {
      code: "upload_intent_expired",
    });
  }

  let resource;
  try {
    resource = await gateway.getResource(intent.publicId, intent.resourceType, intent.deliveryType);
  } catch (err) {
    logger.error({ err, publicId: intent.publicId }, "upload_finalise_verify_failed");
    return fail(502, "Could not verify the uploaded file with storage. Please try again.");
  }
  if (!resource) {
    // Bytes never arrived (or under the wrong type). Keep the intent
    // reserved so the client can retry the upload/finalise within TTL;
    // the orphan sweep destroys anything that does land after expiry.
    return fail(400, "The uploaded file was not found in storage. Please upload it again.", {
      code: "upload_not_in_storage",
    });
  }

  const verification = verifyFinalisedResource(intent, resource);
  if (!verification.ok) {
    if (verification.destroy) {
      await gateway.destroy(intent.publicId, intent.resourceType, intent.deliveryType);
    }
    await deps.store.markIntentStatus(intent.id, "rejected");
    return fail(verification.status, verification.error, { code: "upload_verification_failed" });
  }

  const isPrivate = intent.deliveryType === "authenticated";
  const file = await deps.store.finaliseIntent(intent, {
    ownerId: intent.ownerId,
    originalName: intent.originalName,
    // Private objects get no permanent URL anywhere in our records;
    // delivery is minted per-request from public_id after an auth check.
    storagePath: isPrivate ? `cloudinary-authenticated:${intent.publicId}` : verification.secureUrl,
    mimeType: intent.mimeType,
    sizeBytes: verification.bytes,
    category: intent.category,
    moderationStatus: initialModerationStatus(intent.mimeType),
    publicId: intent.publicId,
    resourceType: intent.resourceType,
    deliveryType: intent.deliveryType,
    format: verification.format,
    status: "ready",
  });
  return { ok: true, status: 201, body: fileResponseBody(file, gateway) };
}

/**
 * Destroy objects whose intent expired without finalising (uploaded but
 * never finalised, or never uploaded) and close the intents, releasing
 * their quota reservation. Bounded per run; safe to call repeatedly.
 */
export async function sweepExpiredUploadIntents(
  deps: UploadDeps,
  limit = 50,
): Promise<{ scanned: number; destroyed: number; closed: number }> {
  const env = deps.env ?? process.env;
  const storage = deps.storage ?? resolveStorageConfig(env);
  if (storage.kind !== "cloudinary") return { scanned: 0, destroyed: 0, closed: 0 };
  const gateway = deps.gateway(storage);
  const now = deps.now?.() ?? new Date();
  const expired = await deps.store.listExpiredReserved(now, Math.min(Math.max(limit, 1), 200));
  let destroyed = 0;
  let closed = 0;
  for (const intent of expired) {
    const gone = await gateway.destroy(intent.publicId, intent.resourceType, intent.deliveryType);
    if (gone) destroyed += 1;
    // Only close once the object is confirmed gone; a failed destroy is
    // retried next sweep instead of orphaning bytes silently.
    if (gone) {
      await deps.store.markIntentStatus(intent.id, "expired");
      closed += 1;
    }
  }
  if (expired.length > 0) {
    logger.info({ scanned: expired.length, destroyed, closed }, "upload_intent_sweep");
  }
  return { scanned: expired.length, destroyed, closed };
}
