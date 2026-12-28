import { jsonb, pgTable, serial, text, timestamp, integer, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { collaborationRequestsTable } from "./collaborationRequests";
import { opportunityApplicationsTable } from "./opportunityApplications";
import { usersTable } from "./users";
import { z } from "zod";

export const collaborationRoomsTable = pgTable("collaboration_rooms", {
  id: serial("id").primaryKey(),
  publicId: text("public_id").notNull().default(sql`gen_random_uuid()::text`),
  requestId: integer("request_id").references(() => collaborationRequestsTable.id, { onDelete: "cascade" }),
  opportunityApplicationId: integer("opportunity_application_id").references(() => opportunityApplicationsTable.id, { onDelete: "cascade" }),
  createdById: integer("created_by_id").notNull().references(() => usersTable.id),
  title: text("title").notNull(),
  brief: text("brief").notNull().default(""),
  splitSuggestion: jsonb("split_suggestion").$type<Record<string, number>>().notNull().default({}),
  status: text("status").notNull().default("active"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  requestUnique: uniqueIndex("collaboration_rooms_request_unique").on(table.requestId),
  opportunityApplicationUnique: uniqueIndex("collaboration_rooms_opportunity_application_unique").on(table.opportunityApplicationId),
  publicIdUnique: uniqueIndex("collaboration_rooms_public_id_unique").on(table.publicId),
}));

export const insertCollaborationRoomSchema = createInsertSchema(collaborationRoomsTable).omit({
  id: true,
  publicId: true,
  createdAt: true,
  updatedAt: true,
});

export type CollaborationRoom = typeof collaborationRoomsTable.$inferSelect;
export type InsertCollaborationRoom = z.infer<typeof insertCollaborationRoomSchema>;
/**
 * Explicit extra members a room participant added. The original pair
 * (accepted collaboration request / opportunity application) always has
 * access without a row here; these rows only widen access.
 */
export const collaborationRoomMembersTable = pgTable("collaboration_room_members", {
  id: serial("id").primaryKey(),
  roomId: integer("room_id").notNull().references(() => collaborationRoomsTable.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id),
  addedById: integer("added_by_id").notNull().references(() => usersTable.id),
  role: text("role").notNull().default("member"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  roomUserUnique: uniqueIndex("collaboration_room_members_room_user_unique").on(table.roomId, table.userId),
  userIdx: index("collaboration_room_members_user_idx").on(table.userId),
}));

export const collaborationRoomMessagesTable = pgTable("collaboration_room_messages", {
  id: serial("id").primaryKey(),
  roomId: integer("room_id").notNull().references(() => collaborationRoomsTable.id, { onDelete: "cascade" }),
  authorId: integer("author_id").notNull().references(() => usersTable.id),
  content: text("content").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  roomCreatedIdx: index("collaboration_room_messages_room_created_idx").on(table.roomId, table.createdAt, table.id),
}));

export const collaborationRoomTasksTable = pgTable("collaboration_room_tasks", {
  id: serial("id").primaryKey(),
  roomId: integer("room_id").notNull().references(() => collaborationRoomsTable.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  status: text("status").notNull().default("open"),
  createdById: integer("created_by_id").notNull().references(() => usersTable.id),
  assigneeId: integer("assignee_id").references(() => usersTable.id),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  roomCreatedIdx: index("collaboration_room_tasks_room_created_idx").on(table.roomId, table.createdAt, table.id),
}));

export type CollaborationRoomMember = typeof collaborationRoomMembersTable.$inferSelect;
export type CollaborationRoomMessage = typeof collaborationRoomMessagesTable.$inferSelect;
export type CollaborationRoomTask = typeof collaborationRoomTasksTable.$inferSelect;
