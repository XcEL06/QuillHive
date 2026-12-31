import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ROOM_MEMBER_CAP,
  clampRoomMessageLimit,
  decideRoomAccess,
  resolveTaskStatus,
  roomNotificationRecipients,
  validateRoomMessage,
  validateRoomTaskTitle,
} from "../features/collaboration/roomActivity.logic";
import {
  libraryContentChanged,
  libraryEditOutcome,
} from "../features/library/libraryEdit.logic";
import {
  canModifyOwnMessage,
  parseConversationPage,
  validateMessageReaction,
} from "../features/messaging/messaging.logic";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const readRoot = (rel: string) =>
  readFileSync(join(process.cwd(), "../..", rel), "utf8");

describe("collaboration room activity rules", () => {
  it("pair access follows the underlying relationship; explicit members keep access", () => {
    const base = { pairIds: [1, 2], explicitMemberIds: [3] };
    expect(decideRoomAccess({ ...base, userId: 1, pairAccessible: true })).toBe("ok");
    // Pair member whose request/application no longer grants access:
    // the room does not confirm itself.
    expect(decideRoomAccess({ ...base, userId: 1, pairAccessible: false })).toBe("missing");
    expect(decideRoomAccess({ ...base, userId: 3, pairAccessible: false })).toBe("ok");
    expect(decideRoomAccess({ ...base, userId: 9, pairAccessible: true })).toBe("forbidden");
    expect(decideRoomAccess({ userId: 1, pairIds: null, pairAccessible: false, explicitMemberIds: [] }))
      .toBe("missing");
  });

  it("validates message/task content and caps", () => {
    expect(validateRoomMessage("  hello  ")).toEqual({ ok: true, content: "hello" });
    expect(validateRoomMessage("").ok).toBe(false);
    expect(validateRoomMessage("x".repeat(2_001)).ok).toBe(false);
    expect(validateRoomTaskTitle("Ship it")).toEqual({ ok: true, title: "Ship it" });
    expect(validateRoomTaskTitle("x".repeat(201)).ok).toBe(false);
    expect(clampRoomMessageLimit(undefined)).toBe(50);
    expect(clampRoomMessageLimit(500)).toBe(100);
    expect(clampRoomMessageLimit(10)).toBe(10);
  });

  it("accepts both task status shapes the UI sends", () => {
    expect(resolveTaskStatus({ status: "done" })).toBe("done");
    expect(resolveTaskStatus({ done: true })).toBe("done");
    expect(resolveTaskStatus({ done: false })).toBe("open");
    expect(resolveTaskStatus({ status: "completed" })).toBeNull();
    expect(resolveTaskStatus({})).toBeNull();
  });

  it("notification recipients exclude the actor, dedupe and cap", () => {
    expect(roomNotificationRecipients([1, 2, 2, 3], 1)).toEqual([2, 3]);
    const many = Array.from({ length: 100 }, (_, i) => i + 2);
    expect(roomNotificationRecipients(many, 1)).toHaveLength(ROOM_MEMBER_CAP);
  });

  it("routes for messages/tasks/members are registered with spam guards", () => {
    const routes = read("src/features/collaboration/collaboration.routes.ts");
    expect(routes).toContain('"/rooms/:roomId/messages"');
    expect(routes).toContain('"/rooms/:roomId/tasks/:taskId"');
    expect(routes).toContain('"/rooms/:roomId/members"');
    expect(routes).toContain('preventSpam("room-messages"');
  });
});

describe("library own-entry edit", () => {
  const current = {
    title: "Old title", summary: "A summary here", body: "<p>x</p>",
    category: "open_reference", tags: ["a"], isPublic: true,
  };

  it("detects real content changes only", () => {
    expect(libraryContentChanged(current, { title: "Old title" })).toBe(false);
    expect(libraryContentChanged(current, { tags: ["a"] })).toBe(false);
    expect(libraryContentChanged(current, { isPublic: false })).toBe(false);
    expect(libraryContentChanged(current, { title: "New title" })).toBe(true);
    expect(libraryContentChanged(current, { tags: ["a", "b"] })).toBe(true);
    expect(libraryContentChanged(current, { body: null })).toBe(true);
  });

  it("changed content re-enters review from any prior state; no-op keeps state", () => {
    expect(libraryEditOutcome("approved", true, true, true))
      .toEqual({ moderationStatus: "pending", isApproved: false, reenteredReview: true });
    expect(libraryEditOutcome("rejected", false, true, true).reenteredReview).toBe(true);
    expect(libraryEditOutcome("hidden", false, true, true).reenteredReview).toBe(true);
    expect(libraryEditOutcome("approved", true, false, true))
      .toEqual({ moderationStatus: "approved", isApproved: true, reenteredReview: false });
  });

  it("PATCH /:id is owner-only and notifies the admin queue", () => {
    const routes = read("src/features/library/library.routes.ts");
    expect(routes).toContain('libraryRouter.patch("/:id", requireAuth');
    expect(routes).toContain("Not your entry");
    expect(routes).toContain("library_review:");
    // Admin routes must stay registered before the slug/owner routes.
    expect(routes.indexOf('"/admin/queue"')).toBeLessThan(routes.indexOf('libraryRouter.patch("/:id"'));
  });
});

describe("DM pagination and message actions", () => {
  it("legacy conversation list keeps 200; paginated calls clamp", () => {
    expect(parseConversationPage({})).toEqual({ limit: 200, offset: 0, paginated: false });
    expect(parseConversationPage({ limit: "500", offset: "200" }))
      .toEqual({ limit: 100, offset: 200, paginated: true });
    expect(parseConversationPage({ offset: "-5" }).offset).toBe(0);
  });

  it("edit/delete are sender-only and blocked after soft-delete", () => {
    expect(canModifyOwnMessage({ senderId: 1, actorId: 1, deletedAt: null })).toBe(true);
    expect(canModifyOwnMessage({ senderId: 1, actorId: 2, deletedAt: null })).toBe(false);
    expect(canModifyOwnMessage({ senderId: 1, actorId: 1, deletedAt: new Date() })).toBe(false);
  });

  it("reactions are an allowlist matching the DB check", () => {
    expect(validateMessageReaction("heart")).toBe("heart");
    expect(validateMessageReaction("fire")).toBeNull();
    expect(validateMessageReaction(undefined)).toBeNull();
  });

  it("deleted content is blanked in thread and list previews", () => {
    const service = read("src/features/messaging/messaging.service.ts");
    expect(service).toContain('content: m.deletedAt ? "" : m.content');
    expect(service).toContain("CASE WHEN deleted_at IS NULL THEN content ELSE '' END");
  });
});

describe("migration 0082", () => {
  const migration = readRoot("packages/utils/db/drizzle/0082_room_activity_dm_actions.sql");

  it("is additive and idempotent", () => {
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS "collaboration_room_members"');
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS "collaboration_room_messages"');
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS "collaboration_room_tasks"');
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS "message_reactions"');
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS "deleted_at"');
    expect(migration.toLowerCase()).not.toMatch(/^\s*(drop|delete|truncate)\b/m);
  });

  it("is registered in the journal", () => {
    const journal = JSON.parse(readRoot("packages/utils/db/drizzle/meta/_journal.json"));
    const tags = journal.entries.map((entry: { tag: string }) => entry.tag);
    expect(tags).toContain("0082_room_activity_dm_actions");
    expect(tags).toContain("0083_sparks_rail_hidden");
    expect(tags).toContain("0084_signup_country");
    expect(tags[tags.length - 1]).toBe("0085_signed_direct_uploads");
  });
});

describe("chains/series/reviews/polls wiring", () => {
  it("chain list supports q + offset and admin reports are not shadowed", () => {
    const routes = read("src/features/chains/chains.routes.ts");
    expect(routes).toContain("ilike(chainsTable.title");
    expect(routes).toContain("nextOffset");
    expect(routes).toContain('if (req.params.id === "admin") return next();');
    expect(routes).toContain("chain_entry:");
  });

  it("series report endpoint exists with visibility + duplicate guards", () => {
    const routes = read("src/features/series/series.routes.ts");
    expect(routes).toContain('seriesRouter.post("/:id/report"');
    expect(routes).toContain("You already reported this series");
  });

  it("review aggregates batch endpoint caps ids", () => {
    const routes = read("src/features/reviews/review.routes.ts");
    expect(routes).toContain('reviewsRouter.get("/aggregates"');
    const service = read("src/features/reviews/review.service.ts");
    expect(service).toContain("REVIEW_AGGREGATE_BATCH_CAP = 50");
  });

  it("poll close notifies voters once", () => {
    const routes = read("src/features/polls/polls.routes.ts");
    expect(routes).toContain("poll_ended:");
    expect(routes).toContain("selectDistinct");
  });
});
