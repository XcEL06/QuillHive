/**
 * Pure rules for collaboration-room activity (messages / tasks / extra
 * members). Kept DB-free so the caps and access decisions are unit
 * testable; the service layer applies them against real rows.
 */

export const ROOM_MESSAGE_MAX_LENGTH = 2_000;
export const ROOM_TASK_TITLE_MAX_LENGTH = 200;
/** Pair + explicit members combined. Rooms are small working groups. */
export const ROOM_MEMBER_CAP = 20;
export const ROOM_TASK_CAP = 200;
export const ROOM_MESSAGE_PAGE_DEFAULT = 50;
export const ROOM_MESSAGE_PAGE_MAX = 100;

export function validateRoomMessage(content: unknown): { ok: true; content: string } | { ok: false; error: string } {
  if (typeof content !== "string" || !content.trim()) {
    return { ok: false, error: "Message content is required" };
  }
  const trimmed = content.trim();
  if (trimmed.length > ROOM_MESSAGE_MAX_LENGTH) {
    return { ok: false, error: `Message must be ${ROOM_MESSAGE_MAX_LENGTH.toLocaleString()} characters or fewer` };
  }
  return { ok: true, content: trimmed };
}

export function validateRoomTaskTitle(title: unknown): { ok: true; title: string } | { ok: false; error: string } {
  if (typeof title !== "string" || !title.trim()) {
    return { ok: false, error: "Task title is required" };
  }
  const trimmed = title.trim();
  if (trimmed.length > ROOM_TASK_TITLE_MAX_LENGTH) {
    return { ok: false, error: `Task title must be ${ROOM_TASK_TITLE_MAX_LENGTH} characters or fewer` };
  }
  return { ok: true, title: trimmed };
}

/** UI sends { status: "open" | "done" } or { done: boolean }; accept both. */
export function resolveTaskStatus(input: { status?: unknown; done?: unknown }): "open" | "done" | null {
  if (input.status === "open" || input.status === "done") return input.status;
  if (typeof input.done === "boolean") return input.done ? "done" : "open";
  return null;
}

export type RoomAccessDecision = "ok" | "missing" | "forbidden";

/**
 * Access decision for a room. The original pair (accepted collaboration
 * request / opportunity application) has access only while that
 * underlying relationship is in an accessible state; explicit members
 * added later keep access regardless. A pair member whose underlying
 * relationship no longer grants access gets "missing" (the room does
 * not confirm itself), everyone else "forbidden", matching the
 * pre-existing getRoom/updateRoom behaviour.
 */
export function decideRoomAccess(input: {
  userId: number;
  pairIds: number[] | null;
  pairAccessible: boolean;
  explicitMemberIds: number[];
}): RoomAccessDecision {
  if (input.pairIds === null && input.explicitMemberIds.length === 0) return "missing";
  if (input.explicitMemberIds.includes(input.userId)) return "ok";
  if (input.pairIds?.includes(input.userId)) {
    return input.pairAccessible ? "ok" : "missing";
  }
  return "forbidden";
}

/** Everyone who should hear about room activity, minus the actor, capped. */
export function roomNotificationRecipients(
  memberIds: number[],
  actorId: number,
  cap = ROOM_MEMBER_CAP,
): number[] {
  return [...new Set(memberIds)].filter((id) => id !== actorId).slice(0, cap);
}

export function clampRoomMessageLimit(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) return ROOM_MESSAGE_PAGE_DEFAULT;
  return Math.min(parsed, ROOM_MESSAGE_PAGE_MAX);
}

/** Positive integer id from a route/body value; NaN and floats are invalid. */
export function isPositiveIntegerId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** Title for the room auto-created when a collaboration is accepted. */
export function collaborationRoomTitle(nameA: string, nameB: string): string {
  const clean = (name: string) => name.trim().replace(/\s+/g, " ").slice(0, 80);
  const a = clean(nameA) || "Collaborator";
  const b = clean(nameB) || "Collaborator";
  return `Collaboration: ${a} & ${b}`.slice(0, 200);
}
