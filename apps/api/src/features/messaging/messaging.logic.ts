/**
 * Pure messaging policy helpers (no DB / socket imports) so the rules that
 * gate DMs are unit-testable: content validation, payment-proposal
 * transitions/caps, socket rate limiting, pagination cursors, new-account
 * request limits and safety-preference merging.
 */

export const MAX_MESSAGE_LENGTH = 5_000;
export const MESSAGE_SEND_LIMIT = { max: 20, windowMs: 60_000 } as const;
export const TYPING_LIMIT = { max: 30, windowMs: 60_000 } as const;
export const JOIN_LIMIT = { max: 60, windowMs: 60_000 } as const;
export const PAYMENT_PROPOSAL_LIMIT = { max: 10, windowMs: 60_000 } as const;
export const MAX_PAYMENT_PROPOSAL_AMOUNT = 1_000_000;

export const PAYMENT_PROPOSAL_CURRENCIES = new Set([
  "USD", "EUR", "GBP", "NGN", "GHS", "KES", "ZAR", "CAD", "AUD", "JPY",
  "INR", "PKR", "BDT", "PHP", "IDR", "BRL", "MXN", "AED", "SAR", "CHF",
  "SEK", "NOK", "DKK", "PLN", "TRY", "EGP", "MAD", "XOF", "XAF", "CNY",
]);

export type MessageContentResult =
  | { ok: true; content: string }
  | { ok: false; error: string };

/** Whitespace-only messages are rejected; length is capped after trim. */
export function validateMessageContent(value: unknown): MessageContentResult {
  if (typeof value !== "string" || !value.trim()) {
    return { ok: false, error: "Message content is required" };
  }
  const content = value.trim();
  if (content.length > MAX_MESSAGE_LENGTH) {
    return { ok: false, error: `Message must be ${MAX_MESSAGE_LENGTH} characters or fewer` };
  }
  return { ok: true, content };
}

export function validatePaymentProposal(amount: unknown, currency: unknown):
  | { ok: true; amount: number; currency: string }
  | { ok: false; error: string } {
  const value = typeof amount === "number" ? amount : Number(amount);
  if (!Number.isFinite(value) || value <= 0) {
    return { ok: false, error: "Amount must be a positive number" };
  }
  if (value > MAX_PAYMENT_PROPOSAL_AMOUNT) {
    return { ok: false, error: `Amount must not exceed ${MAX_PAYMENT_PROPOSAL_AMOUNT}` };
  }
  // Money is stored numeric(14,2): reject sub-cent precision instead of
  // silently rounding a different amount than the proposer typed.
  if (Math.round(value * 100) !== value * 100 && Math.abs(Math.round(value * 100) - value * 100) > 1e-9) {
    return { ok: false, error: "Amount must have at most two decimal places" };
  }
  const code = typeof currency === "string" ? currency.trim().toUpperCase() : "";
  if (!PAYMENT_PROPOSAL_CURRENCIES.has(code)) {
    return { ok: false, error: "Currency is not supported" };
  }
  return { ok: true, amount: Math.round(value * 100) / 100, currency: code };
}

/**
 * Only the non-proposer may accept/reject, and only from "proposed".
 * Accepted/rejected proposals are terminal (no flip-flopping).
 */
export function canTransitionPaymentProposal(input: {
  currentStatus: string;
  nextStatus: string;
  proposerId: number;
  actorId: number;
}): boolean {
  if (input.currentStatus !== "proposed") return false;
  if (input.nextStatus !== "accepted" && input.nextStatus !== "rejected") return false;
  if (input.actorId === input.proposerId) return false;
  return true;
}

/** Fixed-window limiter shared by socket events (mirrors HTTP preventSpam). */
export class FixedWindowRateLimiter {
  private entries = new Map<string, { count: number; resetAt: number }>();
  constructor(private readonly max: number, private readonly windowMs: number) {}

  /** Returns true when the action is allowed (and consumes one slot). */
  tryConsume(key: string, now: number = Date.now()): boolean {
    const existing = this.entries.get(key);
    if (!existing || now >= existing.resetAt) {
      this.entries.set(key, { count: 1, resetAt: now + this.windowMs });
      // Opportunistic cleanup so the map cannot grow unboundedly.
      if (this.entries.size > 10_000) {
        for (const [k, v] of this.entries) if (now >= v.resetAt) this.entries.delete(k);
      }
      return true;
    }
    if (existing.count >= this.max) return false;
    existing.count += 1;
    return true;
  }
}

/** Cursor = last message id seen; load-older pages strictly before it. */
export function parseMessageCursor(value: unknown): number | null {
  const n = typeof value === "string" || typeof value === "number" ? Number(value) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function clampPageLimit(value: unknown, fallback = 50, max = 100): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

/**
 * Brand-new accounts may hold only a few unanswered message requests at
 * once (spam cannon guard); the cap relaxes with account age. Accepted
 * conversations are never limited by this.
 */
export function pendingRequestLimit(accountAgeMs: number): number {
  const day = 24 * 60 * 60_000;
  if (accountAgeMs < day) return 5;
  if (accountAgeMs < 7 * day) return 20;
  return 100;
}

export function directPairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

/**
 * Partial safety-preference updates must preserve fields the caller did
 * not send — previously omitting blockedUserIds wiped the block list.
 */
export function mergeSafetyPreferences(
  existing: { mutedWords: string[]; blockedUserIds: number[]; contentFilter: string } | null,
  patch: { mutedWords?: string[]; blockedUserIds?: number[]; contentFilter?: string },
): { mutedWords: string[]; blockedUserIds: number[]; contentFilter: string } {
  return {
    mutedWords: patch.mutedWords ?? existing?.mutedWords ?? [],
    blockedUserIds: patch.blockedUserIds ?? existing?.blockedUserIds ?? [],
    contentFilter: patch.contentFilter ?? existing?.contentFilter ?? "standard",
  };
}

/** Report targets: never your own content, target must be a real id. */
export function validateReportTarget(input: {
  targetType: string;
  targetId: number;
  reporterId: number;
  ownerId: number | null;
  exists: boolean;
}): { ok: true } | { ok: false; status: number; error: string } {
  if (!Number.isInteger(input.targetId) || input.targetId <= 0) {
    return { ok: false, status: 400, error: "Invalid report target" };
  }
  if (!input.exists) return { ok: false, status: 404, error: "Report target not found" };
  if (input.ownerId !== null && input.ownerId === input.reporterId) {
    return { ok: false, status: 400, error: "You cannot report your own content" };
  }
  return { ok: true };
}

/** Reactions a DM message can carry (mirrors the 0082 DB check). */
export const MESSAGE_REACTIONS = ["heart", "like", "laugh", "wow", "sad", "thanks"] as const;
export type MessageReactionKind = (typeof MESSAGE_REACTIONS)[number];

export function validateMessageReaction(value: unknown): MessageReactionKind | null {
  return typeof value === "string" && (MESSAGE_REACTIONS as readonly string[]).includes(value)
    ? (value as MessageReactionKind)
    : null;
}

/** Edit/delete are sender-only and impossible once soft-deleted. */
export function canModifyOwnMessage(input: {
  senderId: number;
  actorId: number;
  deletedAt: Date | string | null | undefined;
}): boolean {
  return input.senderId === input.actorId && !input.deletedAt;
}

/**
 * A message may only be edited within 15 minutes of being sent
 * (Emmanuel, 2027-01-01). The boundary is inclusive: exactly 15:00
 * after createdAt still edits, anything later is rejected. Delete
 * has no such window. Enforced server-side in editMessage; the web
 * UI mirrors this constant to hide Edit once the window closes.
 */
export const MESSAGE_EDIT_WINDOW_MS = 15 * 60_000;
export const MESSAGE_EDIT_WINDOW_ERROR =
  "Messages can only be edited within 15 minutes of sending.";

export function isWithinMessageEditWindow(
  createdAt: Date | string | number,
  now: Date | number = Date.now(),
): boolean {
  const createdMs = createdAt instanceof Date ? createdAt.getTime() : new Date(createdAt).getTime();
  const nowMs = now instanceof Date ? now.getTime() : now;
  if (!Number.isFinite(createdMs) || !Number.isFinite(nowMs)) return false;
  return nowMs - createdMs <= MESSAGE_EDIT_WINDOW_MS;
}

/** Conversation-list paging: legacy callers keep the 200 cap. */
export const CONVERSATION_LIST_LEGACY_LIMIT = 200;
export const CONVERSATION_LIST_PAGE_MAX = 100;

export function parseConversationPage(query: { limit?: unknown; offset?: unknown }): {
  limit: number;
  offset: number;
  paginated: boolean;
} {
  const paginated = query.limit !== undefined || query.offset !== undefined;
  if (!paginated) return { limit: CONVERSATION_LIST_LEGACY_LIMIT, offset: 0, paginated };
  const offsetRaw = Number(query.offset);
  return {
    limit: clampPageLimit(query.limit, 50, CONVERSATION_LIST_PAGE_MAX),
    offset: Number.isInteger(offsetRaw) && offsetRaw > 0 ? Math.min(offsetRaw, 100_000) : 0,
    paginated,
  };
}
