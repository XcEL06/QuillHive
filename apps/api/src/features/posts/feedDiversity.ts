/**
 * Hard diversity caps for ranked surfaces (Explore, Trending, Motion).
 *
 * Paid Boost may occupy at most 15% of a page (at least one slot) and
 * that cap is hard: overflow boosted posts are dropped from the page,
 * never refilled into it when organic candidates run short — otherwise
 * a page of mostly-boosted posts defeats the cap exactly when organic
 * supply is thin. Same-author (max 2) and official-post (max 1 per 15)
 * caps are soft: they order the page, but overflow fills remaining
 * slots rather than returning a short page.
 */
export function boostCapForLimit(limit: number): number {
  return Math.max(1, Math.floor(Math.max(1, limit) * 0.15));
}

export interface DiversityItem {
  id: number;
  authorId: number;
  isOfficialPost?: boolean | null;
  groupId?: number | null;
}

export function applyFeedDiversity<T extends DiversityItem>(
  ranked: T[],
  limit: number,
  boostedIds: ReadonlySet<number>,
  opts: { groupCap?: number } = {},
): T[] {
  const groupCap = opts.groupCap && opts.groupCap > 0 ? Math.floor(opts.groupCap) : null;
  const safeLimit = Math.max(1, Math.floor(limit));
  const boostCap = boostCapForLimit(safeLimit);
  const officialCap = Math.max(1, Math.ceil(safeLimit / 15));
  const page: T[] = [];
  const softOverflow: T[] = [];
  const authorCount = new Map<number, number>();
  const groupCount = new Map<number, number>();
  let boostedCount = 0;
  let officialCount = 0;

  for (const item of ranked) {
    if (page.length >= safeLimit) break;
    const isBoosted = boostedIds.has(item.id);
    if (isBoosted && boostedCount >= boostCap) continue; // hard cap: dropped
    const authorSeen = authorCount.get(item.authorId) ?? 0;
    if (authorSeen >= 2) { softOverflow.push(item); continue; }
    // Soft per-group cap (home feed: ~2 per group per page) so one
    // busy group cannot flood the page; overflow only fills a short page.
    if (groupCap !== null && item.groupId != null && (groupCount.get(item.groupId) ?? 0) >= groupCap) {
      softOverflow.push(item); continue;
    }
    if (item.isOfficialPost && officialCount >= officialCap) {
      softOverflow.push(item);
      continue;
    }
    page.push(item);
    authorCount.set(item.authorId, authorSeen + 1);
    if (item.groupId != null) groupCount.set(item.groupId, (groupCount.get(item.groupId) ?? 0) + 1);
    if (isBoosted) boostedCount++;
    if (item.isOfficialPost) officialCount++;
  }
  for (const item of softOverflow) {
    if (page.length >= safeLimit) break;
    const isBoosted = boostedIds.has(item.id);
    if (isBoosted && boostedCount >= boostCap) continue;
    page.push(item);
    if (isBoosted) boostedCount++;
  }
  return page;
}
