import { db } from "@workspace/db";
import { postsTable, seriesTable } from "@workspace/db/schema";
import { and, count, eq } from "drizzle-orm";

/**
 * series.post_count is a denormalized cache of "posts assigned to this
 * series (not deleted)". It used to be maintained by +1/-1 at two call
 * sites only, so it drifted: creating a post with a seriesId never
 * incremented it, re-adding a member incremented it again, moving a post
 * between series never decremented the old one, removing a non-member
 * decremented it, and deleting a post never decremented it.
 *
 * The fix is to never do arithmetic on the cached value: after any
 * assignment change, recompute it from the posts table. Reads that serve
 * non-owners additionally override it with a viewer-visible count so
 * draft/private parts are not leaked through the number.
 */
type Executor = Pick<typeof db, "select" | "update">;

export async function recomputeSeriesPostCount(
  seriesId: number | null | undefined,
  executor: Executor = db,
): Promise<number> {
  if (!seriesId) return 0;
  const [row] = await executor
    .select({ total: count() })
    .from(postsTable)
    .where(and(eq(postsTable.seriesId, seriesId), eq(postsTable.isDeleted, false)));
  const total = Number(row?.total ?? 0);
  await executor
    .update(seriesTable)
    .set({ postCount: total, updatedAt: new Date() })
    .where(eq(seriesTable.id, seriesId));
  return total;
}

export async function recomputeSeriesPostCounts(
  seriesIds: Array<number | null | undefined>,
  executor: Executor = db,
): Promise<void> {
  for (const id of [...new Set(seriesIds.filter((v): v is number => !!v))]) {
    await recomputeSeriesPostCount(id, executor);
  }
}
