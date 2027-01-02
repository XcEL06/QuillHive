// DM message reactions. Kinds mirror the API allowlist and the 0082 DB
// check: heart, like, laugh, wow, sad, thanks. A user may hold several
// kinds on one message; picking a kind they already hold removes it.
export const MESSAGE_REACTIONS = [
  { kind: "heart", emoji: "❤️", labelKey: "messages.reactionHeart", fallback: "Heart" },
  { kind: "like", emoji: "👍", labelKey: "messages.reactionLike", fallback: "Like" },
  { kind: "laugh", emoji: "😂", labelKey: "messages.reactionLaugh", fallback: "Laugh" },
  { kind: "wow", emoji: "😮", labelKey: "messages.reactionWow", fallback: "Wow" },
  { kind: "sad", emoji: "😢", labelKey: "messages.reactionSad", fallback: "Sad" },
  { kind: "thanks", emoji: "🙏", labelKey: "messages.reactionThanks", fallback: "Thanks" },
] as const;

export type MessageReactionKind = (typeof MESSAGE_REACTIONS)[number]["kind"];

export interface MessageReactionRow {
  userId: number;
  reaction: string;
}

export function isMessageReactionKind(value: unknown): value is MessageReactionKind {
  return typeof value === "string"
    && MESSAGE_REACTIONS.some((entry) => entry.kind === value);
}

/** Optimistic toggle of one kind for one user; other kinds stay put. */
export function toggleMessageReactionRows(
  rows: MessageReactionRow[] | undefined,
  userId: number,
  kind: MessageReactionKind,
): MessageReactionRow[] {
  const current = rows ?? [];
  const mine = current.some((row) => row.userId === userId && row.reaction === kind);
  return mine
    ? current.filter((row) => !(row.userId === userId && row.reaction === kind))
    : [...current, { userId, reaction: kind }];
}

/** Per-kind counts in picker order, only kinds someone actually used. */
export function summarizeMessageReactions(
  rows: MessageReactionRow[] | undefined,
): Array<{ kind: MessageReactionKind; emoji: string; count: number }> {
  const counts = new Map<string, number>();
  for (const row of rows ?? []) {
    counts.set(row.reaction, (counts.get(row.reaction) ?? 0) + 1);
  }
  return MESSAGE_REACTIONS
    .filter((entry) => (counts.get(entry.kind) ?? 0) > 0)
    .map((entry) => ({ kind: entry.kind, emoji: entry.emoji, count: counts.get(entry.kind) ?? 0 }));
}
