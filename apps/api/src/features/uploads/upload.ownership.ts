import { db } from "@workspace/db";
import { uploadedFilesTable } from "@workspace/db/schema";
import { inArray } from "drizzle-orm";
import { isValidMediaUrl, uploadedFileIdFromUrl } from "./upload.logic";

/**
 * Ownership check for media being attached to a record.
 *
 * Uploads are authenticated and recorded in uploaded_files with an owner.
 * When a record (post, profile, group, ad, …) references one of our uploads
 * — by /api/file/<id> URL or by its stored Cloudinary URL — that upload must
 * exist and belong to the user attaching it. Otherwise anyone could attach
 * (or claim as their avatar) another user's private/support upload by
 * guessing its sequential id, or persist a URL pointing at a failed upload.
 *
 * Plain external http(s) URLs that are not in uploaded_files stay allowed
 * (OAuth avatars, gallery external artwork, ad creative hosted elsewhere).
 */
export async function assertOwnedMediaUrls(
  userId: number,
  urls: Array<string | null | undefined>,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const candidates = urls.filter(
    (url): url is string => typeof url === "string" && url.trim().length > 0,
  );
  for (const url of candidates) {
    if (!isValidMediaUrl(url)) {
      return { ok: false, status: 400, error: "Media URL is invalid. Upload the file again." };
    }
  }
  if (candidates.length === 0) return { ok: true };

  const ids = [
    ...new Set(
      candidates
        .map((url) => uploadedFileIdFromUrl(url))
        .filter((id): id is number => id !== null),
    ),
  ];
  const externalUrls = candidates.filter((url) => uploadedFileIdFromUrl(url) === null);

  if (ids.length > 0) {
    const rows = await db
      .select({ id: uploadedFilesTable.id, ownerId: uploadedFilesTable.ownerId })
      .from(uploadedFilesTable)
      .where(inArray(uploadedFilesTable.id, ids));
    const byId = new Map(rows.map((row) => [row.id, row.ownerId]));
    for (const id of ids) {
      if (!byId.has(id)) {
        return {
          ok: false,
          status: 400,
          error: "An attached file could not be found. Please upload it again.",
        };
      }
      if (byId.get(id) !== userId) {
        return {
          ok: false,
          status: 403,
          error: "You can only attach files you uploaded yourself.",
        };
      }
    }
  }

  if (externalUrls.length > 0) {
    const rows = await db
      .select({
        storagePath: uploadedFilesTable.storagePath,
        ownerId: uploadedFilesTable.ownerId,
      })
      .from(uploadedFilesTable)
      .where(inArray(uploadedFilesTable.storagePath, externalUrls));
    for (const row of rows) {
      if (row.ownerId !== userId) {
        return {
          ok: false,
          status: 403,
          error: "You can only attach files you uploaded yourself.",
        };
      }
    }
  }

  return { ok: true };
}
