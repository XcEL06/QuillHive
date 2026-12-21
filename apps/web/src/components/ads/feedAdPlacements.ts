export interface FeedAdCandidate {
  id: number;
  isSponsored?: boolean;
  isBoosted?: boolean;
}

const ORGANIC_POSTS_PER_AD = 7;

export function getFeedAdPlacementPostIds(posts: readonly FeedAdCandidate[]): Set<number> {
  const placements = new Set<number>();
  let organicPostCount = 0;

  posts.forEach((post, index) => {
    if (post.isSponsored || post.isBoosted) return;

    organicPostCount += 1;
    if (organicPostCount % ORGANIC_POSTS_PER_AD === 0 && index < posts.length - 1) {
      placements.add(post.id);
    }
  });

  return placements;
}

/**
 * Where paid Sponsored ads sit in the feed: after post index 2, then
 * every 6 posts. Any ads that do not fit (short or empty feed — the
 * normal case on a young platform) trail the post list instead of never
 * being delivered at all.
 */
export function getSponsoredAdPlacements(
  postCount: number,
  adCount: number,
): { afterPostIndex: Map<number, number>; trailingAdIndexes: number[] } {
  const afterPostIndex = new Map<number, number>();
  let adIndex = 0;
  for (let postIndex = 2; postIndex < postCount && adIndex < adCount; postIndex += 6) {
    afterPostIndex.set(postIndex, adIndex);
    adIndex += 1;
  }
  const trailingAdIndexes: number[] = [];
  for (; adIndex < adCount; adIndex += 1) trailingAdIndexes.push(adIndex);
  return { afterPostIndex, trailingAdIndexes };
}
