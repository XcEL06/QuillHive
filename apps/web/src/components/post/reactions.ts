export const REACTION_TYPES = [
  "like",
  "love",
  "celebrate",
  "support",
  "insightful",
  "funny",
  "wow",
  "sad",
  "angry",
] as const;

export type ReactionType = (typeof REACTION_TYPES)[number];

export const REACTIONS: Array<{
  type: ReactionType;
  emoji: string;
  labelKey: string;
  fallback: string;
}> = [
  { type: "like", emoji: "👍", labelKey: "post.reactionLike", fallback: "Like" },
  { type: "love", emoji: "❤️", labelKey: "post.reactionLove", fallback: "Love" },
  { type: "celebrate", emoji: "🎉", labelKey: "post.reactionCelebrate", fallback: "Celebrate" },
  { type: "support", emoji: "🤝", labelKey: "post.reactionSupport", fallback: "Support" },
  { type: "insightful", emoji: "💡", labelKey: "post.reactionInsightful", fallback: "Insightful" },
  { type: "funny", emoji: "😂", labelKey: "post.reactionFunny", fallback: "Funny" },
  { type: "wow", emoji: "😮", labelKey: "post.reactionWow", fallback: "Wow" },
  { type: "sad", emoji: "😢", labelKey: "post.reactionSad", fallback: "Sad" },
  { type: "angry", emoji: "😡", labelKey: "post.reactionAngry", fallback: "Angry" },
];

export function isReactionType(value: unknown): value is ReactionType {
  return typeof value === "string" && (REACTION_TYPES as readonly string[]).includes(value);
}

export function reactionEmoji(type: ReactionType | null | undefined): string | null {
  if (!type) return null;
  return REACTIONS.find((r) => r.type === type)?.emoji ?? null;
}

/** Top reaction emojis by count (for the summary next to the total). */
export function topReactionEmojis(
  counts: Partial<Record<ReactionType, number>> | null | undefined,
  max = 3,
): string[] {
  if (!counts) return [];
  return REACTIONS
    .map((r) => ({ emoji: r.emoji, count: counts[r.type] ?? 0 }))
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, max)
    .map((r) => r.emoji);
}

/**
 * Optimistic result of tapping: quick tap (requested undefined) toggles any
 * existing reaction off or adds a plain like; picking a type creates,
 * switches, or untoggles when it's already the current reaction.
 * Mirrors the server logic in apps/api/src/features/posts/reactions.ts.
 */
export function optimisticReaction(
  current: ReactionType | null,
  count: number,
  requested: ReactionType | undefined,
): { reaction: ReactionType | null; count: number } {
  if (requested === undefined) {
    return current
      ? { reaction: null, count: Math.max(0, count - 1) }
      : { reaction: "like", count: count + 1 };
  }
  if (!current) return { reaction: requested, count: count + 1 };
  if (current === requested) return { reaction: null, count: Math.max(0, count - 1) };
  return { reaction: requested, count };
}

/**
 * Optimistic per-type counts for the same tap optimisticReaction models,
 * so the top-emoji summary moves with the button instead of waiting for
 * the server round trip. Returns null when there was no breakdown to
 * update (the server response will supply one).
 */
export function optimisticReactionCounts(
  counts: Partial<Record<ReactionType, number>> | null | undefined,
  current: ReactionType | null,
  requested: ReactionType | undefined,
): Partial<Record<ReactionType, number>> | null {
  if (!counts) return null;
  const next: Partial<Record<ReactionType, number>> = { ...counts };
  const { reaction } = optimisticReaction(current, 0, requested);
  if (current && current !== reaction) {
    next[current] = Math.max(0, (next[current] ?? 0) - 1);
  }
  if (reaction && reaction !== current) {
    next[reaction] = (next[reaction] ?? 0) + 1;
  }
  return next;
}
