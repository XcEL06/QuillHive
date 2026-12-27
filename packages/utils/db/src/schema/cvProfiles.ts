import { pgTable, serial, integer, jsonb, timestamp } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

/** Owner-only CV overrides. Auto-fill comes from profile/settings/workspace;
 * edits here never write back to the public profile. */
export const cvProfilesTable = pgTable("cv_profiles", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().unique().references(() => usersTable.id),
  data: jsonb("data").notNull().default({}),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
export type CvProfile = typeof cvProfilesTable.$inferSelect;
