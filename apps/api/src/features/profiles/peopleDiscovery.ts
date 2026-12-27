import { and, eq, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { followsTable, usersTable } from "@workspace/db/schema";

/**
 * The one condition every people-discovery surface must use (global
 * search, /users/search, /users list, recommended, suggested,
 * suggested-creators, featured, hireable): a person is discoverable
 * only when their account is live (not deleted, not banned), they opted
 * into search (showInSearch), their profile visibility allows this
 * viewer (public, or followers-only when the viewer already follows
 * them; private profiles are never discovered), and neither side has
 * blocked the other (caller passes the mutual block set). The viewer
 * never discovers themselves.
 */
export function peopleDiscoveryCondition(
  viewerId: number | null,
  blockedIds: Iterable<number> = [],
) {
  const blocked = [...new Set([...blockedIds].filter((id) => Number.isInteger(id)))];
  const visibility = viewerId === null
    ? eq(usersTable.profileVisibility, "public")
    : or(
        eq(usersTable.profileVisibility, "public"),
        and(
          eq(usersTable.profileVisibility, "followers"),
          sql`EXISTS (
            SELECT 1 FROM follows discovery_follow
            WHERE discovery_follow.follower_id = ${viewerId}
              AND discovery_follow.following_id = ${usersTable.id}
          )`,
        )!,
      )!;
  return and(
    eq(usersTable.isDeleted, false),
    eq(usersTable.isBanned, false),
    isNull(usersTable.deactivatedAt),
    eq(usersTable.showInSearch, true),
    visibility,
    ...(viewerId !== null ? [ne(usersTable.id, viewerId)] : []),
    ...(blocked.length > 0 ? [notInArray(usersTable.id, blocked)] : []),
  )!;
}

/**
 * Strip contact/location fields a discovered person has not chosen to
 * show. Discovery payloads must never carry email or location just
 * because the row was selected: email only with showEmail, location and
 * country only with showLocation (the owner always sees their own).
 * The show* flags themselves are settings, not payload.
 */
export function shapeDiscoveredPerson<T extends Record<string, unknown>>(
  row: T,
  viewerId: number | null,
): T {
  const shaped: Record<string, unknown> = { ...row };
  const isOwner = viewerId !== null && shaped.id === viewerId;
  if (!isOwner) {
    if (shaped.showEmail !== true) delete shaped.email;
    if (shaped.showLocation !== true) {
      if ("location" in shaped) shaped.location = null;
      if ("country" in shaped) shaped.country = null;
    }
  }
  delete shaped.showEmail;
  delete shaped.showLocation;
  return shaped as T;
}

/**
 * A block severs the follow relationship in both directions. The block
 * write itself lives in safety/blocks.*; the follow side enforces the
 * severing whenever it observes a blocked pair (follow attempt,
 * followers/following lists, counts), so a blocked account can never
 * keep follower-only access through a stale follow row.
 */
export async function severFollowsBetween(aId: number, bId: number): Promise<void> {
  if (aId === bId) return;
  await db.delete(followsTable).where(or(
    and(eq(followsTable.followerId, aId), eq(followsTable.followingId, bId)),
    and(eq(followsTable.followerId, bId), eq(followsTable.followingId, aId)),
  ));
}
