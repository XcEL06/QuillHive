import { pgTable, text, serial, timestamp, integer, boolean, index, uniqueIndex, jsonb } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { usersTable } from "./users";

export const notificationsTable = pgTable("notifications", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id),
  type: text("type").notNull(),
  // Null for system-generated notifications (milestones, boosts, official
  // system notices, ...). ON DELETE SET NULL so deleting an actor account
  // does not block on, or cascade-delete, other users' notifications.
  actorId: integer("actor_id").references(() => usersTable.id, { onDelete: "set null" }),
  postId: integer("post_id"),
  groupId: integer("group_id"),
  url: text("url"),
  message: text("message").notNull(),
  title: text("title"),
  groupCount: integer("group_count").default(1),
  // Distinct actor ids folded into an aggregated row (likes). groupCount
  // is derived from this set so A→B→A counts 2 people, not 3 events.
  groupActorIds: jsonb("group_actor_ids").$type<number[]>(),
  isRead: boolean("is_read").notNull().default(false),
  category: text("category").notNull().default("social"),
  digestGroup: text("digest_group"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => ({
  idxNotificationsUserId: index("idx_notifications_user_id").on(t.userId),
  idxNotificationsIsRead: index("idx_notifications_is_read").on(t.isRead),
  idxNotificationsCreatedAt: index("idx_notifications_created_at").on(t.createdAt),
  idxNotificationsUserUnreadCreated: index("idx_notifications_user_unread_created").on(t.userId, t.isRead, t.createdAt),
  idxBirthdayNotificationsUserYear: uniqueIndex("idx_birthday_notifications_user_year")
    .on(t.userId, t.digestGroup)
    .where(sql`${t.type} = 'birthday'`),
  idxNotificationsUserCreatedId: index("idx_notifications_user_created_id")
    .on(t.userId, t.createdAt, t.id),
  idxNotificationsUserDigestGroup: index("idx_notifications_user_digest_group")
    .on(t.userId, t.digestGroup)
    .where(sql`${t.digestGroup} IS NOT NULL`),
  idxNotificationsUserTypePost: index("idx_notifications_user_type_post")
    .on(t.userId, t.type, t.postId),
}));

export const insertNotificationSchema = createInsertSchema(notificationsTable).omit({ id: true, createdAt: true });
export type Notification = typeof notificationsTable.$inferSelect;
export type InsertNotification = z.infer<typeof insertNotificationSchema>;
