export interface SuggestedCreatorLike {
  id?: number;
  username: string;
  displayName?: string;
  isFollowing?: boolean;
}

/** Drop self, duplicates, already-followed and malformed rows. */
export function filterSuggestedCreators<T extends SuggestedCreatorLike>(
  creators: T[],
  self: { id?: number; username?: string } | null | undefined,
): T[] {
  const seen = new Set<string>();
  return creators.filter((creator) => {
    if (!creator?.username || !creator.displayName) return false;
    if (creator.isFollowing) return false;
    if (self && (creator.id === self.id || creator.username === self.username)) return false;
    const key = creator.id != null ? `id:${creator.id}` : `u:${creator.username}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

