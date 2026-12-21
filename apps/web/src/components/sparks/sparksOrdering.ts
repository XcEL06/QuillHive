export interface SparkGroupLike {
  authorId: number;
  hasUnviewed: boolean;
  sparks: Array<{ createdAt?: string | Date | null; viewed?: boolean }>;
}

/** A group is fully watched when it has Sparks and none are unviewed. */
export function isFullyWatched(group: SparkGroupLike): boolean {
  return group.sparks.length > 0 && !group.hasUnviewed && group.sparks.every((s) => s.viewed !== false);
}

export function latestSparkTime(group: SparkGroupLike): number {
  let latest = 0;
  for (const spark of group.sparks) {
    const time = spark.createdAt ? new Date(spark.createdAt).getTime() : 0;
    if (Number.isFinite(time) && time > latest) latest = time;
  }
  return latest;
}

/**
 * Sparks line order: users with unviewed Sparks first, most recent Spark
 * first within each group; fully watched users pushed to the back (still
 * most recent first among themselves). `justWatchedAuthorIds` lets the UI
 * move a user to the end immediately, before the next server refresh
 * confirms the persisted viewed state.
 */
export function sortSparkGroups<T extends SparkGroupLike>(
  groups: readonly T[],
  justWatchedAuthorIds: ReadonlySet<number> = new Set(),
): T[] {
  const watched = (group: T) => justWatchedAuthorIds.has(group.authorId) || isFullyWatched(group);
  return [...groups].sort((a, b) => {
    const watchedDelta = Number(watched(a)) - Number(watched(b));
    if (watchedDelta !== 0) return watchedDelta;
    return latestSparkTime(b) - latestSparkTime(a);
  });
}

/**
 * Playback sequence when opening the viewer at `startIndex`: that user,
 * then each following user, wrapping around to the users before the start
 * point, so auto-advance visits everyone exactly once before closing.
 */
export function sparkPlaybackSequence<T>(groups: readonly T[], startIndex: number): T[] {
  if (groups.length === 0) return [];
  const start = ((startIndex % groups.length) + groups.length) % groups.length;
  return [...groups.slice(start), ...groups.slice(0, start)];
}
