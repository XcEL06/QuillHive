// Post reactions: a reaction is a like with a type. Every reaction counts
// exactly like a plain like everywhere likes are counted (ranking, trust,
// milestones) — only the stored type and the button's face differ.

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

export function isReactionType(value: unknown): value is ReactionType {
  return typeof value === "string" && (REACTION_TYPES as readonly string[]).includes(value);
}

/**
 * Parse the optional reactionType from a like request body.
 * Returns { ok: true, reactionType } where reactionType is undefined for a
 * plain quick-tap toggle (no type sent), or { ok: false } for garbage.
 */
export function parseReactionType(
  body: unknown,
): { ok: true; reactionType: ReactionType | undefined } | { ok: false } {
  if (!body || typeof body !== "object") return { ok: true, reactionType: undefined };
  const raw = (body as { reactionType?: unknown }).reactionType;
  if (raw === undefined || raw === null) return { ok: true, reactionType: undefined };
  if (!isReactionType(raw)) return { ok: false };
  return { ok: true, reactionType: raw };
}

export type ReactionAction = "create" | "switch" | "remove";

/**
 * Decide what a like request does given the viewer's existing reaction.
 * - No type sent (quick tap): toggle — remove if present, else create 'like'.
 * - Type sent: create if none, switch if different, remove if the same
 *   (picking your current reaction again untoggles it).
 */
export function nextReactionAction(
  existing: ReactionType | null,
  requested: ReactionType | undefined,
): { action: ReactionAction; reactionType: ReactionType | null } {
  if (requested === undefined) {
    return existing
      ? { action: "remove", reactionType: null }
      : { action: "create", reactionType: "like" };
  }
  if (!existing) return { action: "create", reactionType: requested };
  if (existing === requested) return { action: "remove", reactionType: null };
  return { action: "switch", reactionType: requested };
}

export type ReactionCounts = Record<ReactionType, number>;

export function emptyReactionCounts(): ReactionCounts {
  return { like: 0, love: 0, celebrate: 0, support: 0, insightful: 0, funny: 0, wow: 0, sad: 0, angry: 0 };
}

/** Fold grouped DB rows ({reactionType, count}) into a full breakdown. */
export function summarizeReactionCounts(
  rows: Array<{ reactionType: string | null; count: number }>,
): ReactionCounts {
  const counts = emptyReactionCounts();
  for (const row of rows) {
    // Legacy/unknown values count as plain likes, matching the column default.
    const type = isReactionType(row.reactionType) ? row.reactionType : "like";
    counts[type] += Number(row.count) || 0;
  }
  return counts;
}
