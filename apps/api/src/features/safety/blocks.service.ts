import { db } from "@workspace/db";
import { conversationParticipantsTable, conversationsTable, mutedUsersTable, safetyPreferencesTable } from "@workspace/db/schema";
import { and, eq, or, sql } from "drizzle-orm";

const cache = new Map<number, { ids: number[]; until: number }>();
const TTL_MS = 30_000;

function parseIds(text: string | null | undefined): number[] {
  try {
    const v = JSON.parse(text || "[]");
    return Array.isArray(v) ? v.filter((n) => Number.isInteger(n)) : [];
  } catch {
    return [];
  }
}

/** IDs of users whom `userId` has blocked. */
export async function getBlockedByUser(userId: number): Promise<number[]> {
  const cached = cache.get(userId);
  if (cached && cached.until > Date.now()) return cached.ids;
  const [row] = await db
    .select({ blocked: safetyPreferencesTable.blockedUserIds })
    .from(safetyPreferencesTable)
    .where(eq(safetyPreferencesTable.userId, userId));
  const ids = parseIds(row?.blocked);
  cache.set(userId, { ids, until: Date.now() + TTL_MS });
  return ids;
}

/** IDs of users who have blocked `userId` (slow path; uses LIKE on JSON text). */
export async function getBlockersOfUser(userId: number): Promise<number[]> {
  const rows = await db
    .select({ userId: safetyPreferencesTable.userId, blocked: safetyPreferencesTable.blockedUserIds })
    .from(safetyPreferencesTable)
    .where(sql`${safetyPreferencesTable.blockedUserIds} LIKE ${"%" + userId + "%"}`);
  return rows.filter((r) => parseIds(r.blocked).includes(userId)).map((r) => r.userId);
}

/** Both directions: IDs the viewer should never see content from. */
export async function getMutualBlockSet(viewerId: number): Promise<Set<number>> {
  const [a, b] = await Promise.all([getBlockedByUser(viewerId), getBlockersOfUser(viewerId)]);
  return new Set([...a, ...b]);
}

/** True if `viewerId` is blocked by `targetId` or has blocked `targetId`. */
export async function isBlockedBetween(viewerId: number, targetId: number): Promise<boolean> {
  if (viewerId === targetId) return false;
  const [aBlockedB, bBlockedA] = await Promise.all([
    getBlockedByUser(viewerId),
    getBlockedByUser(targetId),
  ]);
  return aBlockedB.includes(targetId) || bBlockedA.includes(viewerId);
}

/** Add a user to viewer's block list. */
export async function blockUser(viewerId: number, targetId: number): Promise<void> {
  if (viewerId === targetId) return;
  const [row] = await db
    .select()
    .from(safetyPreferencesTable)
    .where(eq(safetyPreferencesTable.userId, viewerId));
  if (!row) {
    await db
      .insert(safetyPreferencesTable)
      .values({ userId: viewerId, blockedUserIds: JSON.stringify([targetId]) });
  } else {
    const ids = new Set(parseIds(row.blockedUserIds));
    ids.add(targetId);
    await db
      .update(safetyPreferencesTable)
      .set({ blockedUserIds: JSON.stringify([...ids]), updatedAt: new Date() })
      .where(eq(safetyPreferencesTable.userId, viewerId));
  }
  cache.delete(viewerId);
  // Block side-effects for DMs: clear the blocker's unread in the shared
  // 1:1 thread, decline any pending request between the pair, and evict
  // both users' sockets from the room. Message rows are preserved so a
  // report filed before/after the block still has evidence for admins.
  try {
    const pairKey = viewerId < targetId ? `${viewerId}:${targetId}` : `${targetId}:${viewerId}`;
    const threads = await db.select({ id: conversationsTable.id, requestStatus: conversationsTable.requestStatus })
      .from(conversationsTable)
      .where(and(eq(conversationsTable.directPairKey, pairKey), eq(conversationsTable.isGroup, false)));
    const { evictUserFromConversation } = await import("../../lib/socket");
    for (const thread of threads) {
      await db.update(conversationParticipantsTable).set({ unreadCount: 0 })
        .where(and(eq(conversationParticipantsTable.conversationId, thread.id),
          eq(conversationParticipantsTable.userId, viewerId)));
      if (thread.requestStatus === "pending_request") {
        await db.update(conversationsTable)
          .set({ requestStatus: "declined", updatedAt: new Date() })
          .where(eq(conversationsTable.id, thread.id));
      }
      evictUserFromConversation(viewerId, thread.id);
      evictUserFromConversation(targetId, thread.id);
    }
  } catch {
    // Block itself already persisted; DM cleanup is best-effort and the
    // read paths also exclude blocked threads.
  }
}

export async function unblockUser(viewerId: number, targetId: number): Promise<void> {
  const [row] = await db
    .select()
    .from(safetyPreferencesTable)
    .where(eq(safetyPreferencesTable.userId, viewerId));
  if (!row) return;
  const ids = parseIds(row.blockedUserIds).filter((id) => id !== targetId);
  await db
    .update(safetyPreferencesTable)
    .set({ blockedUserIds: JSON.stringify(ids), updatedAt: new Date() })
    .where(eq(safetyPreferencesTable.userId, viewerId));
  cache.delete(viewerId);
}

export async function getMutedByUser(userId: number): Promise<number[]> {
  const rows = await db
    .select({ mutedId: mutedUsersTable.mutedId })
    .from(mutedUsersTable)
    .where(eq(mutedUsersTable.muterId, userId));
  return rows.map((row) => row.mutedId);
}

export async function muteUser(viewerId: number, targetId: number): Promise<void> {
  if (viewerId === targetId) return;
  await db.insert(mutedUsersTable).values({ muterId: viewerId, mutedId: targetId }).onConflictDoNothing();
  try {
    const pairKey = viewerId < targetId ? `${viewerId}:${targetId}` : `${targetId}:${viewerId}`;
    const threads = await db.select({ id: conversationsTable.id }).from(conversationsTable)
      .where(and(eq(conversationsTable.directPairKey, pairKey), eq(conversationsTable.isGroup, false)));
    for (const thread of threads) {
      await db.update(conversationParticipantsTable).set({ unreadCount: 0 })
        .where(and(eq(conversationParticipantsTable.conversationId, thread.id),
          eq(conversationParticipantsTable.userId, viewerId)));
    }
  } catch { /* mute persisted; unread read path also excludes muted */ }
}

export async function getMutedUserIds(userId: number): Promise<number[]> {
  return getMutedByUser(userId);
}

export async function unmuteUser(viewerId: number, targetId: number): Promise<void> {
  await db.delete(mutedUsersTable).where(and(eq(mutedUsersTable.muterId, viewerId), eq(mutedUsersTable.mutedId, targetId)));
}
