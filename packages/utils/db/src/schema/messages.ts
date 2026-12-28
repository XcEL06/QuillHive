import { pgTable, text, serial, timestamp, integer, boolean, numeric, index, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { usersTable } from "./users";

export const conversationsTable = pgTable("conversations", {
  id: serial("id").primaryKey(),
  isGroup: boolean("is_group").notNull().default(false),
  groupName: text("group_name"),
  opportunityId: integer("opportunity_id"),
  contextType: text("context_type"),
  contextId: integer("context_id"),
  requestStatus: text("request_status").notNull().default("accepted"),
  requestRecipientId: integer("request_recipient_id").references(() => usersTable.id),
  // "minUserId:maxUserId" for 1:1 threads so start/apply/collaboration
  // dedupe to one conversation instead of scanning participations.
  directPairKey: text("direct_pair_key"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const paymentProposalsTable = pgTable("conversation_payment_proposals", {
  id: serial("id").primaryKey(),
  conversationId: integer("conversation_id").notNull().references(() => conversationsTable.id),
  proposerId: integer("proposer_id").notNull().references(() => usersTable.id),
  amount: numeric("amount", { precision: 14, scale: 2, mode: "number" }).notNull(),
  currency: text("currency").notNull().default("USD"),
  note: text("note"),
  status: text("status").notNull().default("proposed"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const conversationParticipantsTable = pgTable("conversation_participants", {
  id: serial("id").primaryKey(),
  conversationId: integer("conversation_id").notNull().references(() => conversationsTable.id),
  userId: integer("user_id").notNull().references(() => usersTable.id),
  unreadCount: integer("unread_count").notNull().default(0),
  joinedAt: timestamp("joined_at").defaultNow().notNull(),
});

export const messagesTable = pgTable("messages", {
  id: serial("id").primaryKey(),
  conversationId: integer("conversation_id").notNull().references(() => conversationsTable.id),
  senderId: integer("sender_id").notNull().references(() => usersTable.id),
  content: text("content").notNull(),
  // Client-generated idempotency key: a retried send (double tap, flaky
  // network) returns the original message instead of duplicating it.
  clientMessageId: text("client_message_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  deliveredAt: timestamp("delivered_at"),
  seenAt: timestamp("seen_at"),
  editedAt: timestamp("edited_at"),
  // Soft delete: row + content stay for reports/appeals; the API stops
  // returning the content once deletedAt is set.
  deletedAt: timestamp("deleted_at"),
});

export const messageReactionsTable = pgTable("message_reactions", {
  id: serial("id").primaryKey(),
  messageId: integer("message_id").notNull().references(() => messagesTable.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id),
  reaction: text("reaction").notNull().default("heart"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  messageUserReactionUnique: uniqueIndex("message_reactions_message_user_reaction_unique")
    .on(table.messageId, table.userId, table.reaction),
  messageIdx: index("message_reactions_message_idx").on(table.messageId),
}));

export const insertConversationSchema = createInsertSchema(conversationsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertMessageSchema = createInsertSchema(messagesTable).omit({ id: true, createdAt: true });

export type Conversation = typeof conversationsTable.$inferSelect;
export type Message = typeof messagesTable.$inferSelect;
export type PaymentProposal = typeof paymentProposalsTable.$inferSelect;
export type InsertMessage = z.infer<typeof insertMessageSchema>;
export type MessageReaction = typeof messageReactionsTable.$inferSelect;
