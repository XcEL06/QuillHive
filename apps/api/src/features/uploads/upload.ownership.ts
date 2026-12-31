import { db } from "@workspace/db";
import { uploadedFilesTable } from "@workspace/db/schema";
import { inArray, or } from "drizzle-orm";
import {
  isValidMediaUrl,
  parseOwnCloudinaryUrl,
  resolveStorageConfig,
  uploadedFileIdFromUrl,
} from "./upload.logic";

export interface OwnedFileRow {
  id: number;
  ownerId: number | null;
  storagePath: string;
  publicId: string | null;
}

type OwnershipResult = { ok: true } | { ok: false; status: number; error: string };

/**
 * Pure ownership decision over already-fetched rows (unit-testable).
 *
 * A reference to one of OUR uploads — by /api/file/<id>, by its stored
 * URL, or by any Cloudinary URL variant (transform/version segments) of
 * an object in our cloud — must resolve to an uploaded_files row owned
 * by the attaching user. An own-cloud URL with no row is rejected too:
 * previously it passed as a "plain external URL", so anyone could claim
 * another user's upload (or an unrecorded object) by URL. Genuinely
 * external http(s) URLs (OAuth avatars, external artwork) stay allowed.
 */
export function decideMediaOwnership(
  userId: number,
  urls: string[],
  rows: OwnedFileRow[],
  cloudName?: string | null,
): OwnershipResult {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const byStoragePath = new Map(rows.map((row) => [row.storagePath, row]));
  const byPublicId = new Map(
    rows.filter((row) => row.publicId).map((row) => [row.publicId as string, row]),
  );

  for (const url of urls) {
    const id = uploadedFileIdFromUrl(url);
    if (id !== null) {
      const row = byId.get(id);
      if (!row) {
        return { ok: false, status: 400, error: "An attached file could not be found. Please upload it again." };
      }
      if (row.ownerId !== userId) {
        return { ok: false, status: 403, error: "You can only attach files you uploaded yourself." };
      }
      continue;
    }

    const ownCloud = parseOwnCloudinaryUrl(url, cloudName);
    const row =
      byStoragePath.get(url) ?? (ownCloud ? byPublicId.get(ownCloud.publicId) : undefined);
    if (row) {
      if (row.ownerId !== userId) {
        return { ok: false, status: 403, error: "You can only attach files you uploaded yourself." };
      }
      continue;
    }
    if (ownCloud) {
      return {
        ok: false,
        status: 400,
        error: "An attached file could not be found. Please upload it again.",
      };
    }
    // Plain external URL: allowed.
  }
  return { ok: true };
}

/**
 * Ownership check for media being attached to a record. Uploads are
 * authenticated and recorded in uploaded_files with an owner; attaching
 * someone else's upload by guessing its id or reusing its Cloudinary
 * URL (any variant) is rejected.
 */
export async function assertOwnedMediaUrls(
  userId: number,
  urls: Array<string | null | undefined>,
): Promise<OwnershipResult> {
  const candidates = urls.filter(
    (url): url is string => typeof url === "string" && url.trim().length > 0,
  );
  for (const url of candidates) {
    if (!isValidMediaUrl(url)) {
      return { ok: false, status: 400, error: "Media URL is invalid. Upload the file again." };
    }
  }
  if (candidates.length === 0) return { ok: true };

  const storage = resolveStorageConfig();
  const cloudName = storage.kind === "cloudinary" ? storage.cloudName : null;

  const ids = [
    ...new Set(
      candidates
        .map((url) => uploadedFileIdFromUrl(url))
        .filter((id): id is number => id !== null),
    ),
  ];
  const externalUrls = candidates.filter((url) => uploadedFileIdFromUrl(url) === null);
  const publicIds = [
    ...new Set(
      externalUrls
        .map((url) => parseOwnCloudinaryUrl(url, cloudName)?.publicId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];

  const conditions = [
    ...(ids.length > 0 ? [inArray(uploadedFilesTable.id, ids)] : []),
    ...(externalUrls.length > 0 ? [inArray(uploadedFilesTable.storagePath, externalUrls)] : []),
    ...(publicIds.length > 0 ? [inArray(uploadedFilesTable.publicId, publicIds)] : []),
  ];
  const rows =
    conditions.length > 0
      ? await db
          .select({
            id: uploadedFilesTable.id,
            ownerId: uploadedFilesTable.ownerId,
            storagePath: uploadedFilesTable.storagePath,
            publicId: uploadedFilesTable.publicId,
          })
          .from(uploadedFilesTable)
          .where(conditions.length === 1 ? conditions[0] : or(...conditions))
      : [];

  return decideMediaOwnership(userId, candidates, rows, cloudName);
}
