import { describe, expect, it } from "vitest";
import {
  FixedWindowRateLimiter,
  MESSAGE_SEND_LIMIT,
  canTransitionPaymentProposal,
  clampPageLimit,
  directPairKey,
  mergeSafetyPreferences,
  parseMessageCursor,
  pendingRequestLimit,
  validateMessageContent,
  validatePaymentProposal,
  validateReportTarget,
} from "../features/messaging/messaging.logic";
import {
  canAccessPrivateUpload,
  isPrivateUpload,
} from "../features/uploads/upload.logic";

describe("message content validation", () => {
  it("rejects whitespace-only and empty messages", () => {
    expect(validateMessageContent("   \n\t ").ok).toBe(false);
    expect(validateMessageContent("").ok).toBe(false);
    expect(validateMessageContent(undefined).ok).toBe(false);
  });
  it("trims and caps length", () => {
    expect(validateMessageContent("  hi  ")).toEqual({ ok: true, content: "hi" });
    expect(validateMessageContent("x".repeat(5_001)).ok).toBe(false);
  });
});

describe("payment proposals", () => {
  it("validates amount caps, precision and currency allowlist", () => {
    expect(validatePaymentProposal(100, "usd")).toEqual({ ok: true, amount: 100, currency: "USD" });
    expect(validatePaymentProposal(0, "USD").ok).toBe(false);
    expect(validatePaymentProposal(-5, "USD").ok).toBe(false);
    expect(validatePaymentProposal(1_000_001, "USD").ok).toBe(false);
    expect(validatePaymentProposal(10.999, "USD").ok).toBe(false);
    expect(validatePaymentProposal(100, "XXX").ok).toBe(false);
    expect(validatePaymentProposal(Number.NaN, "USD").ok).toBe(false);
  });
  it("only the non-proposer may resolve a proposed proposal, once", () => {
    const base = { currentStatus: "proposed", proposerId: 1, actorId: 2 };
    expect(canTransitionPaymentProposal({ ...base, nextStatus: "accepted" })).toBe(true);
    expect(canTransitionPaymentProposal({ ...base, nextStatus: "rejected" })).toBe(true);
    // Self-accept is forbidden.
    expect(canTransitionPaymentProposal({ ...base, actorId: 1, nextStatus: "accepted" })).toBe(false);
    // Terminal states cannot flip.
    expect(canTransitionPaymentProposal({ ...base, currentStatus: "accepted", nextStatus: "rejected" })).toBe(false);
    expect(canTransitionPaymentProposal({ ...base, currentStatus: "rejected", nextStatus: "accepted" })).toBe(false);
    expect(canTransitionPaymentProposal({ ...base, nextStatus: "proposed" })).toBe(false);
  });
});

describe("socket rate limiting matches HTTP ceiling", () => {
  it("allows 20 sends/min then blocks, per user, resetting after window", () => {
    const limiter = new FixedWindowRateLimiter(MESSAGE_SEND_LIMIT.max, MESSAGE_SEND_LIMIT.windowMs);
    const t0 = 1_000_000;
    for (let i = 0; i < 20; i++) expect(limiter.tryConsume("user:1", t0 + i)).toBe(true);
    expect(limiter.tryConsume("user:1", t0 + 21)).toBe(false);
    // Other users unaffected; window resets.
    expect(limiter.tryConsume("user:2", t0 + 21)).toBe(true);
    expect(limiter.tryConsume("user:1", t0 + 60_001)).toBe(true);
  });
});

describe("DM attachment privacy", () => {
  const file = { category: "message", moderationStatus: "approved", ownerId: 1 };
  it("message uploads are private even when auto-approved (image/PDF/text)", () => {
    expect(isPrivateUpload(file)).toBe(true);
    expect(isPrivateUpload({ category: "message", moderationStatus: "pending_review" })).toBe(true);
    expect(isPrivateUpload({ category: "post", moderationStatus: "approved" })).toBe(false);
  });
  it("owner and conversation participant can open; strangers cannot", () => {
    expect(canAccessPrivateUpload(file, { id: 1, role: "user" })).toBe(true);
    // Recipient (participant) can open every type incl. pending_review.
    expect(canAccessPrivateUpload(
      file,
      { id: 2, role: "user" },
      { isConversationParticipant: true },
    )).toBe(true);
    expect(canAccessPrivateUpload(file, { id: 3, role: "user" })).toBe(false);
    expect(canAccessPrivateUpload(file, { id: 3, role: "user" }, { isConversationParticipant: false })).toBe(false);
    expect(canAccessPrivateUpload(file, null, { isConversationParticipant: true })).toBe(false);
    // Staff keep evidence access for reported messages.
    expect(canAccessPrivateUpload(file, { id: 9, role: "moderator" })).toBe(true);
    // Participant flag does not leak support files.
    expect(canAccessPrivateUpload(
      { category: "support", ownerId: 1 },
      { id: 2, role: "user" },
      { isConversationParticipant: true },
    )).toBe(false);
  });
});

describe("pagination cursor", () => {
  it("parses only positive integer cursors and clamps limits", () => {
    expect(parseMessageCursor("42")).toBe(42);
    expect(parseMessageCursor("0")).toBeNull();
    expect(parseMessageCursor("-1")).toBeNull();
    expect(parseMessageCursor("abc")).toBeNull();
    expect(parseMessageCursor(undefined)).toBeNull();
    expect(clampPageLimit(10)).toBe(10);
    expect(clampPageLimit(10_000)).toBe(100);
    expect(clampPageLimit(undefined)).toBe(50);
  });
});

describe("new-account request limits and pair key", () => {
  it("caps unanswered requests for new accounts, relaxing with age", () => {
    const hour = 60 * 60_000;
    expect(pendingRequestLimit(hour)).toBe(5);
    expect(pendingRequestLimit(3 * 24 * hour)).toBe(20);
    expect(pendingRequestLimit(30 * 24 * hour)).toBe(100);
  });
  it("pair key is order-independent", () => {
    expect(directPairKey(7, 3)).toBe("3:7");
    expect(directPairKey(3, 7)).toBe("3:7");
  });
});

describe("safety preferences partial update", () => {
  it("omitting blockedUserIds does not wipe the block list", () => {
    const existing = { mutedWords: ["x"], blockedUserIds: [5, 6], contentFilter: "strict" };
    expect(mergeSafetyPreferences(existing, { contentFilter: "off" })).toEqual({
      mutedWords: ["x"], blockedUserIds: [5, 6], contentFilter: "off",
    });
    expect(mergeSafetyPreferences(existing, { blockedUserIds: [] }).blockedUserIds).toEqual([]);
    expect(mergeSafetyPreferences(null, {})).toEqual({
      mutedWords: [], blockedUserIds: [], contentFilter: "standard",
    });
  });
});

describe("report target validation", () => {
  it("requires existence and rejects own content", () => {
    expect(validateReportTarget({ targetType: "message", targetId: 1, reporterId: 2, ownerId: 3, exists: true }).ok).toBe(true);
    expect(validateReportTarget({ targetType: "message", targetId: 1, reporterId: 2, ownerId: 2, exists: true }))
      .toMatchObject({ ok: false, status: 400 });
    expect(validateReportTarget({ targetType: "user", targetId: 99, reporterId: 2, ownerId: null, exists: false }))
      .toMatchObject({ ok: false, status: 404 });
    expect(validateReportTarget({ targetType: "user", targetId: 0, reporterId: 2, ownerId: null, exists: false }).ok).toBe(false);
  });
});
