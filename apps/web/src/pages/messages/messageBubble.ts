/**
 * Pure message-bubble policy for the Messages page: the 15-minute edit
 * window (mirrors MESSAGE_EDIT_WINDOW_MS in the API's messaging.logic,
 * which is the enforcing side), consecutive-message grouping, and the
 * compact bubble classes. Kept separate from Messages.tsx so the rules
 * are unit-testable without rendering the whole page.
 */

/** Edit only within 15 minutes of sending; boundary is inclusive. */
export const MESSAGE_EDIT_WINDOW_MS = 15 * 60_000;

export function canEditMessage(
  createdAt: string | number | Date,
  now: number = Date.now(),
): boolean {
  const createdMs = createdAt instanceof Date ? createdAt.getTime() : new Date(createdAt).getTime();
  if (!Number.isFinite(createdMs) || !Number.isFinite(now)) return false;
  return now - createdMs <= MESSAGE_EDIT_WINDOW_MS;
}

/** Consecutive messages from one sender inside this gap read as one group. */
export const MESSAGE_GROUP_GAP_MS = 5 * 60_000;

export interface GroupableMessage {
  senderId: number;
  createdAt: string;
  deletedAt?: string | null;
}

/**
 * Grouped = same sender as the previous message, sent shortly after it.
 * Grouped bubbles sit tighter together, drop the repeated avatar/label,
 * and only the last bubble of a group carries the timestamp row.
 */
export function isGroupedWithPrevious(
  previous: GroupableMessage | undefined,
  message: GroupableMessage,
): boolean {
  if (!previous || previous.senderId !== message.senderId) return false;
  const gap = new Date(message.createdAt).getTime() - new Date(previous.createdAt).getTime();
  return Number.isFinite(gap) && gap >= 0 && gap <= MESSAGE_GROUP_GAP_MS;
}

/**
 * Compact bubble (LinkedIn/Facebook density): small padding, 13px text
 * on mobile so many messages fit one screen and a 360px phone never
 * squeezes, still readable. Text stays selectable for manual copying.
 */
export const MESSAGE_BUBBLE_CLASS =
  "min-w-0 select-text rounded-2xl px-2.5 py-1.5 text-[13px] leading-[18px] shadow-sm sm:px-3 sm:text-sm sm:leading-5";

/** Row wrapper: capped width so bubbles never span the full phone. */
export const MESSAGE_ROW_CLASS = "flex max-w-[88%] items-end gap-1 sm:max-w-[78%]";

/** Vertical rhythm: tight inside a group, a breath between groups. */
export const MESSAGE_GROUPED_GAP_CLASS = "mt-[3px]";
export const MESSAGE_NEW_GROUP_GAP_CLASS = "mt-2.5";
