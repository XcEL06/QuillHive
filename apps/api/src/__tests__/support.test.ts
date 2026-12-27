import { describe, expect, it } from "vitest";
import {
  canTransitionStatus,
  isPublicIntakeMessage,
  parsePublicIntakeEmail,
  statusAfterOwnerReply,
  ticketAging,
} from "../features/support/support.logic";
import { hasPermission } from "../middleware/admin";
import { canAccessPrivateUpload, isPrivateUpload } from "../features/uploads/upload.logic";

describe("support status flow", () => {
  it("allows the normal lifecycle and admin reopen", () => {
    expect(canTransitionStatus("open", "pending")).toBe(true);
    expect(canTransitionStatus("pending", "resolved")).toBe(true);
    expect(canTransitionStatus("resolved", "closed")).toBe(true);
    expect(canTransitionStatus("closed", "open")).toBe(true);
    expect(canTransitionStatus("open", "open")).toBe(true);
  });
  it("rejects skipping reopen out of closed/resolved", () => {
    expect(canTransitionStatus("closed", "pending")).toBe(false);
    expect(canTransitionStatus("closed", "resolved")).toBe(false);
    expect(canTransitionStatus("resolved", "pending")).toBe(false);
    expect(canTransitionStatus("bogus", "open")).toBe(false);
  });
  it("owner reply reopens resolved, closed is final", () => {
    expect(statusAfterOwnerReply("resolved")).toBe("open");
    expect(statusAfterOwnerReply("pending")).toBe("open");
    expect(statusAfterOwnerReply("closed")).toBeNull();
  });
});

describe("support permissions matrix", () => {
  it("moderators have no support inbox access", () => {
    expect(hasPermission({ role: "moderator" }, "manage_support")).toBe(false);
    expect(hasPermission({ role: "user" }, "manage_support")).toBe(false);
  });
  it("admins and super_admins manage support", () => {
    expect(hasPermission({ role: "admin" }, "manage_support")).toBe(true);
    expect(hasPermission({ role: "super_admin" }, "manage_support")).toBe(true);
  });
});

describe("public intake reply routing", () => {
  it("extracts the customer email from contact and appeal submissions", () => {
    expect(parsePublicIntakeEmail("Name: Ada\nEmail: Ada@Example.com\nCategory: bug\n\nHelp"))
      .toBe("ada@example.com");
    expect(parsePublicIntakeEmail("APPEAL\nUsername: ada\nEmail: ada@example.com\n\nPlease"))
      .toBe("ada@example.com");
    expect(parsePublicIntakeEmail("DMCA TAKEDOWN\nWork: x\nInfringing URL: https://e.com\nContact: Ada <ada@example.com>"))
      .toBe("ada@example.com");
  });
  it("registered-user messages are not public intake", () => {
    expect(isPublicIntakeMessage("My post disappeared, email me at a@b.com")).toBe(false);
    expect(parsePublicIntakeEmail("Email: a@b.com")).toBeNull();
  });
});

describe("ticket aging / SLA", () => {
  const now = new Date("2026-12-27T12:00:00Z");
  it("flags active tickets past their severity target", () => {
    const t = ticketAging({ severity: "urgent", status: "open", createdAt: "2026-12-27T00:00:00Z" }, now);
    expect(t.ageHours).toBe(12);
    expect(t.slaBreached).toBe(true);
  });
  it("resolved tickets never breach", () => {
    const t = ticketAging({ severity: "urgent", status: "resolved", createdAt: "2026-12-01T00:00:00Z" }, now);
    expect(t.slaBreached).toBe(false);
  });
});

describe("support attachment privacy", () => {
  const supportFile = { category: "support", ownerId: 7, moderationStatus: "approved" };
  it("support files are private even when approved", () => {
    expect(isPrivateUpload(supportFile)).toBe(true);
    expect(isPrivateUpload({ category: "post", moderationStatus: "approved" })).toBe(false);
    expect(isPrivateUpload({ category: "post", moderationStatus: "pending_review" })).toBe(true);
  });
  it("owner and admins can read; moderators and other users cannot", () => {
    expect(canAccessPrivateUpload(supportFile, { id: 7, role: "user" })).toBe(true);
    expect(canAccessPrivateUpload(supportFile, { id: 1, role: "admin" })).toBe(true);
    expect(canAccessPrivateUpload(supportFile, { id: 1, role: "super_admin" })).toBe(true);
    expect(canAccessPrivateUpload(supportFile, { id: 2, role: "moderator" })).toBe(false);
    expect(canAccessPrivateUpload(supportFile, { id: 8, role: "user" })).toBe(false);
    expect(canAccessPrivateUpload(supportFile, null)).toBe(false);
  });
  it("moderation files allow moderators", () => {
    expect(canAccessPrivateUpload({ category: "moderation", ownerId: 7 }, { id: 2, role: "moderator" })).toBe(true);
  });
});
