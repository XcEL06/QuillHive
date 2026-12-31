import { db } from "@workspace/db";
import { uploadIntentsTable, uploadedFilesTable } from "@workspace/db/schema";
import { and, asc, eq, gt, gte, lt, sql } from "drizzle-orm";
import { quotaExceeded } from "./upload.logic";
import type { UploadStore } from "./upload.service";

/**
 * Drizzle implementation of the upload store. Quota reservation and
 * finalisation run in transactions under a per-user advisory lock, so
 * concurrent sign requests cannot race past the daily caps (the old
 * count-then-upload check could).
 */
export const drizzleUploadStore: UploadStore = {
  async reserveIntent(intent, quota) {
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"upload-quota:" + intent.ownerId}))`);
      const [finalised] = await tx
        .select({
          count: sql<number>`count(*)::int`,
          bytes: sql<number>`coalesce(sum(${uploadedFilesTable.sizeBytes}), 0)::bigint`,
        })
        .from(uploadedFilesTable)
        .where(
          and(
            eq(uploadedFilesTable.ownerId, intent.ownerId),
            gte(uploadedFilesTable.createdAt, quota.since),
          ),
        );
      const [reserved] = await tx
        .select({
          count: sql<number>`count(*)::int`,
          bytes: sql<number>`coalesce(sum(${uploadIntentsTable.declaredSizeBytes}), 0)::bigint`,
        })
        .from(uploadIntentsTable)
        .where(
          and(
            eq(uploadIntentsTable.ownerId, intent.ownerId),
            eq(uploadIntentsTable.status, "reserved"),
            gt(uploadIntentsTable.expiresAt, quota.now),
            gte(uploadIntentsTable.createdAt, quota.since),
          ),
        );
      if (
        quotaExceeded({
          finalisedCount: finalised?.count ?? 0,
          finalisedBytes: Number(finalised?.bytes ?? 0),
          reservedCount: reserved?.count ?? 0,
          reservedBytes: Number(reserved?.bytes ?? 0),
          newBytes: intent.declaredSizeBytes,
          maxFiles: quota.maxFiles,
          maxBytes: quota.maxBytes,
        })
      ) {
        return { ok: false as const, reason: "quota" as const };
      }
      const [row] = await tx.insert(uploadIntentsTable).values(intent).returning();
      return { ok: true as const, intent: row };
    });
  },

  async getIntentByPublicId(publicId) {
    const [row] = await db
      .select()
      .from(uploadIntentsTable)
      .where(eq(uploadIntentsTable.publicId, publicId));
    return row ?? null;
  },

  async getFileById(id) {
    const [row] = await db
      .select()
      .from(uploadedFilesTable)
      .where(eq(uploadedFilesTable.id, id));
    return row ?? null;
  },

  async finaliseIntent(intent, file) {
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"upload-finalise:" + intent.publicId}))`);
      const [current] = await tx
        .select()
        .from(uploadIntentsTable)
        .where(eq(uploadIntentsTable.id, intent.id));
      if (current?.status === "finalised" && current.uploadedFileId) {
        const [existing] = await tx
          .select()
          .from(uploadedFilesTable)
          .where(eq(uploadedFilesTable.id, current.uploadedFileId));
        if (existing) return existing;
      }
      const [inserted] = await tx
        .insert(uploadedFilesTable)
        .values(file)
        .onConflictDoNothing({ target: uploadedFilesTable.publicId })
        .returning();
      const row =
        inserted ??
        (
          await tx
            .select()
            .from(uploadedFilesTable)
            .where(eq(uploadedFilesTable.publicId, intent.publicId))
        )[0];
      if (!row) throw new Error("upload record was not created");
      await tx
        .update(uploadIntentsTable)
        .set({ status: "finalised", uploadedFileId: row.id, finalisedAt: new Date() })
        .where(eq(uploadIntentsTable.id, intent.id));
      return row;
    });
  },

  async markIntentStatus(intentId, status) {
    await db
      .update(uploadIntentsTable)
      .set({ status })
      .where(and(eq(uploadIntentsTable.id, intentId), eq(uploadIntentsTable.status, "reserved")));
  },

  async listExpiredReserved(now, limit) {
    return db
      .select()
      .from(uploadIntentsTable)
      .where(and(eq(uploadIntentsTable.status, "reserved"), lt(uploadIntentsTable.expiresAt, now)))
      .orderBy(asc(uploadIntentsTable.expiresAt))
      .limit(limit);
  },
};
