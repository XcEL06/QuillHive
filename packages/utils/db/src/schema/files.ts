import { pgTable, text, serial, timestamp, integer, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

export const uploadedFilesTable = pgTable("uploaded_files", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").references(() => usersTable.id),
  originalName: text("original_name").notNull(),
  storagePath: text("storage_path").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  category: text("category").notNull().default("general"),
  moderationStatus: text("moderation_status").notNull().default("approved"),
  thumbnailPath: text("thumbnail_path"),
  // Direct signed Cloudinary uploads (migration 0085). Legacy rows have
  // NULL public_id and status 'ready'; new rows are created only by the
  // finalise step after Admin-API verification, so status starts 'ready'
  // there too — 'pending_review' quarantine lives in moderation_status
  // plus authenticated delivery until approved.
  publicId: text("public_id"),
  resourceType: text("resource_type"),
  deliveryType: text("delivery_type").notNull().default("upload"),
  format: text("format"),
  status: text("status").notNull().default("ready"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  publicIdUnique: uniqueIndex("uploaded_files_public_id_unique").on(table.publicId),
  ownerCreatedIdx: index("idx_uploaded_files_owner_created").on(table.ownerId, table.createdAt),
}));

/**
 * A signed direct-upload reservation. Created at sign time (quota is
 * reserved against it), finalised once the bytes are verified in
 * Cloudinary, expired/rejected otherwise. The server-generated
 * public_id is the only object name the signature allows.
 */
export const uploadIntentsTable = pgTable("upload_intents", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull().references(() => usersTable.id),
  publicId: text("public_id").notNull(),
  category: text("category").notNull().default("general"),
  mimeType: text("mime_type").notNull(),
  declaredSizeBytes: integer("declared_size_bytes").notNull(),
  originalName: text("original_name").notNull(),
  resourceType: text("resource_type").notNull(),
  deliveryType: text("delivery_type").notNull().default("upload"),
  allowedFormats: text("allowed_formats").notNull(),
  // reserved | finalised | rejected | expired
  status: text("status").notNull().default("reserved"),
  uploadedFileId: integer("uploaded_file_id").references(() => uploadedFilesTable.id),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  finalisedAt: timestamp("finalised_at"),
}, (table) => ({
  publicIdUnique: uniqueIndex("upload_intents_public_id_unique").on(table.publicId),
  ownerStatusIdx: index("idx_upload_intents_owner_status").on(table.ownerId, table.status),
  expiryIdx: index("idx_upload_intents_status_expiry").on(table.status, table.expiresAt),
}));

export type UploadedFile = typeof uploadedFilesTable.$inferSelect;
export type UploadIntent = typeof uploadIntentsTable.$inferSelect;
