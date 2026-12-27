/**
 * Home feed pagination helpers.
 *
 * The API paginates by `page`/`limit` offset (there is no cursor and no
 * `hasMore`/`nextCursor` in the feed payload yet — see contract note for
 * Part A). Ranked pages can therefore overlap when new posts arrive or
 * scores shift between requests, so the client must:
 *  - dedupe by post id when appending a page (never render a card twice),
 *  - stop offering "Load more" on a short page (< limit) or on a page
 *    that added nothing new, instead of paging forever.
 */
export interface IdentifiedPost {
  id: number;
}

export function mergeUniquePosts<T extends IdentifiedPost>(
  existing: readonly T[],
  next: readonly T[],
): { posts: T[]; added: number } {
  const seen = new Set(existing.map((post) => post.id));
  const fresh = next.filter((post) => {
    if (seen.has(post.id)) return false;
    seen.add(post.id);
    return true;
  });
  return { posts: [...existing, ...fresh], added: fresh.length };
}

/**
 * Whether another page is worth requesting after receiving `received`
 * posts of which `added` were new. A full page of duplicates means the
 * ranked window is not advancing for this client; stop rather than burn
 * requests (resource-burn constraint).
 */
export function feedHasMore(received: number, added: number, limit: number): boolean {
  if (received <= 0 || added <= 0) return false;
  return received >= limit;
}
