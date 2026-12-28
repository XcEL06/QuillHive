import { db } from "@workspace/db";
import { postsTable } from "@workspace/db/schema";
import { inArray } from "drizzle-orm";

type Executor = Pick<typeof db, "update">;

/**
 * Soft-remove group posts (moderation removal, member removal with
 * posts, group deletion). Rows are retained with isDeleted set so
 * moderation history, reports and appeals keep their evidence;
 * permanent purge is a separate, explicitly approved retention job —
 * never a side effect of a group action.
 */
export async function softRemoveGroupPosts(
  postIds: number[],
  executor: Executor = db,
): Promise<void> {
  const ids = [...new Set(postIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) return;
  await executor.update(postsTable)
    .set({ isDeleted: true, deletedAt: new Date(), isPublished: false, updatedAt: new Date() })
    .where(inArray(postsTable.id, ids));
}
