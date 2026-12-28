import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { escapeLike, likeContainsPattern, likePrefixPattern } from "../lib/likeEscape";
import {
  clearLoginFailures,
  getLoginFailureCount,
  isLoginLockedOut,
  recordLoginFailure,
  LOGIN_FAILURE_LIMIT,
} from "../lib/loginLockout";
import {
  canReportGroupPost,
  canTransitionMemberStatus,
  groupInviteCodeCandidates,
  hashGroupInviteCode,
  isGroupVisibilityLoosening,
  isModerationActivity,
  pickOwnerSuccessor,
} from "../features/groups/groupGuards";
import {
  isUniqueViolation,
  REGISTER_CONFLICT,
  sanitizeOnboardingList,
  turnstileRequired,
} from "../features/profiles/authGuards";

const src = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8");

describe("ILIKE wildcard escaping", () => {
  it("escapes %, _ and backslash so search text matches literally", () => {
    expect(escapeLike("100%_done\\")).toBe("100\\%\\_done\\\\");
    expect(likeContainsPattern("%")).toBe("%\\%%");
    expect(likePrefixPattern("a_b")).toBe("a\\_b%");
    expect(escapeLike("plain-name")).toBe("plain-name");
  });
});

describe("login lockout (server-side counter)", () => {
  it("locks out at the limit and clears on success", async () => {
    const ip = "203.0.113.9";
    const email = "lockout-test@example.com";
    await clearLoginFailures(ip, email);
    expect(await isLoginLockedOut(ip, email)).toBe(false);
    for (let i = 0; i < LOGIN_FAILURE_LIMIT; i += 1) {
      await recordLoginFailure(ip, email);
    }
    expect(await getLoginFailureCount(ip, email)).toBe(LOGIN_FAILURE_LIMIT);
    expect(await isLoginLockedOut(ip, email)).toBe(true);
    // A different IP for the same account is not locked out.
    expect(await isLoginLockedOut("203.0.113.10", email)).toBe(false);
    await clearLoginFailures(ip, email);
    expect(await isLoginLockedOut(ip, email)).toBe(false);
  });

  it("login checks the lockout before verifying and burns dummy work for unknown accounts", () => {
    const controller = src("features/profiles/profile.controller.ts");
    const lockoutCheck = controller.indexOf("isLoginLockedOut(rawIp, normalizedEmail)");
    const verify = controller.indexOf("verifyPassword(password, user.passwordHash)");
    expect(lockoutCheck).toBeGreaterThan(-1);
    expect(lockoutCheck).toBeLessThan(verify);
    expect(controller).toContain("verifyPasswordAgainstDummy(password)");
  });
});

describe("register guards", () => {
  it("turnstile is required whenever configured in production", () => {
    expect(turnstileRequired({ NODE_ENV: "production", TURNSTILE_SECRET_KEY: "s" } as NodeJS.ProcessEnv)).toBe(true);
    expect(turnstileRequired({ NODE_ENV: "production" } as NodeJS.ProcessEnv)).toBe(false);
    expect(turnstileRequired({ NODE_ENV: "development", TURNSTILE_SECRET_KEY: "s" } as NodeJS.ProcessEnv)).toBe(false);
  });

  it("unique violations are detected through wrapped causes", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(isUniqueViolation({ cause: { cause: { code: "23505" } } })).toBe(true);
    expect(isUniqueViolation({ code: "23503" })).toBe(false);
    expect(isUniqueViolation(new Error("boom"))).toBe(false);
  });

  it("register conflicts are generic and identical for email/username/race", () => {
    expect(REGISTER_CONFLICT.status).toBe(409);
    const controller = src("features/profiles/profile.controller.ts");
    expect(controller).not.toContain("Email already registered");
    expect(controller).toContain("isUniqueViolation(error)");
    // Turnstile token must survive body validation to be enforced.
    expect(src("features/profiles/profile.routes.ts")).toContain("turnstileToken: z.string().max(2048).optional()");
    // Verify-email is rate limited.
    expect(src("features/profiles/profile.routes.ts")).toContain('authRouter.post("/verify-email", authStrictLimit');
  });
});

describe("onboarding caps", () => {
  it("bounds, cleans and de-duplicates onboarding lists", () => {
    expect(sanitizeOnboardingList([" Writing ", "writing", 42, "", "x".repeat(100)], 10, 60))
      .toEqual(["Writing", "x".repeat(60)]);
    expect(sanitizeOnboardingList(Array.from({ length: 30 }, (_, i) => `g${i}`), 10, 60)).toHaveLength(10);
    expect(sanitizeOnboardingList("not-a-list", 10, 60)).toEqual([]);
  });
});

describe("group visibility loosening guard", () => {
  it("detects loosening via privacy, type, or both", () => {
    const priv = { privacy: "private", type: "private" };
    expect(isGroupVisibilityLoosening(priv, { privacy: "open" })).toBe(true);
    expect(isGroupVisibilityLoosening(priv, { privacy: "public" })).toBe(true);
    expect(isGroupVisibilityLoosening(priv, { type: "public" })).toBe(true);
    expect(isGroupVisibilityLoosening(priv, { privacy: "private", type: "private" })).toBe(false);
    expect(isGroupVisibilityLoosening({ privacy: "open", type: "public" }, { privacy: "private", type: "private" })).toBe(false);
    expect(isGroupVisibilityLoosening({ privacy: "public", type: "private" }, { privacy: "open" })).toBe(true);
    expect(isGroupVisibilityLoosening({ privacy: "open", type: "secret" }, { type: "private" })).toBe(true);
  });
});

describe("member status transitions", () => {
  it("never activates pending, invited, banned or left members", () => {
    expect(canTransitionMemberStatus("active", "muted")).toBe(true);
    expect(canTransitionMemberStatus("muted", "active")).toBe(true);
    for (const from of ["pending", "invited", "banned", "left"]) {
      expect(canTransitionMemberStatus(from, "active")).toBe(false);
      expect(canTransitionMemberStatus(from, "muted")).toBe(false);
    }
  });
});

describe("owner succession", () => {
  const at = (iso: string) => new Date(iso);
  it("picks longest-serving admin, then moderator, then member", () => {
    const members = [
      { userId: 1, role: "owner", status: "active", joinedAt: at("2026-01-01") },
      { userId: 2, role: "member", status: "active", joinedAt: at("2026-01-02") },
      { userId: 3, role: "admin", status: "active", joinedAt: at("2026-02-01") },
      { userId: 4, role: "admin", status: "muted", joinedAt: at("2026-01-15") },
      { userId: 5, role: "admin", status: "pending", joinedAt: at("2025-01-01") },
      { userId: 6, role: "moderator", status: "banned", joinedAt: at("2025-06-01") },
    ];
    expect(pickOwnerSuccessor(members, 1)).toBe(4);
    expect(pickOwnerSuccessor(members.filter((m) => m.role !== "admin"), 1)).toBe(2);
    expect(pickOwnerSuccessor([members[0]], 1)).toBeNull();
  });
});

describe("group invite tokens", () => {
  it("hashes invite codes for storage and accepts legacy raw codes", () => {
    const code = "abc123";
    expect(hashGroupInviteCode(code)).toMatch(/^[a-f0-9]{64}$/);
    expect(hashGroupInviteCode(code)).not.toBe(code);
    expect(groupInviteCodeCandidates(code)).toEqual([hashGroupInviteCode(code), code]);
    const admin = src("features/groups/groupAdmin.routes.ts");
    expect(admin).toContain("inviteCode: hashGroupInviteCode(inviteCode)");
    expect(admin).toContain("groupInviteAcceptLimit");
  });
});

describe("report view access and moderation exposure", () => {
  it("requires view access to report a group post", () => {
    const base = { privacy: "open", type: "public", isMember: false, isSuperAdmin: false, postPublished: true };
    expect(canReportGroupPost(base)).toBe(true);
    expect(canReportGroupPost({ ...base, privacy: "private" })).toBe(false);
    expect(canReportGroupPost({ ...base, privacy: "private", isMember: true })).toBe(true);
    expect(canReportGroupPost({ ...base, type: "secret" })).toBe(false);
    expect(canReportGroupPost({ ...base, postPublished: false })).toBe(false);
    expect(canReportGroupPost({ ...base, postPublished: false, isMember: true })).toBe(true);
  });

  it("classifies moderation activity as non-public", () => {
    for (const action of ["member_banned", "member_muted", "post_reported", "join_request_approved", "report_escalate"]) {
      expect(isModerationActivity(action)).toBe(true);
    }
    for (const action of ["member_joined", "post_created", "announcement_posted", "poll_ended"]) {
      expect(isModerationActivity(action)).toBe(false);
    }
  });
});

describe("group route wiring", () => {
  it("direct invites require consent instead of force-adding", () => {
    const admin = src("features/groups/groupAdmin.routes.ts");
    expect(admin).toContain('status: approvingRequest ? "active" : "invited"');
    expect(admin).toContain('"/:id/invite/decline"');
  });

  it("join-request review is unified through one handler", () => {
    const admin = src("features/groups/groupAdmin.routes.ts");
    expect(admin.match(/async function reviewJoinRequest/g)).toHaveLength(1);
    expect(admin).toContain('reviewJoinRequest(req, res, "approve")');
    expect(admin).toContain('reviewJoinRequest(req, res, "deny")');
    expect(admin).toContain("isBlockedBetween(group.creatorId, request.userId)");
  });

  it("archived groups reject joins and posts; poll vote and approval are atomic", () => {
    const groups = src("routes/groups.ts");
    expect(groups).toContain("This group is archived and no longer accepts members");
    expect(groups).toContain("This group is archived and no longer accepts posts");
    expect(groups).toContain('.for("update")');
    const admin = src("features/groups/groupAdmin.routes.ts");
    expect(admin).toContain('eq(groupPostDetailsTable.approvalStatus, "pending")');
    // Mentions fire on approval, not on pending creation.
    expect(groups).toContain("if (!needsApproval) {");
    expect(admin).toContain("processMentions(postId, groupPost.content, groupPost.authorId)");
  });

  it("group deletions are soft, never permanent", () => {
    expect(src("routes/groups.ts")).not.toContain("deletePostsPermanently");
    expect(src("features/groups/groupAdmin.routes.ts")).not.toContain("deletePostsPermanently");
    expect(src("routes/groups.ts")).toContain("isDeleted: true, isArchived: true");
  });

  it("mentions do not leak private or unpublished posts", () => {
    const mentions = src("features/mentions/mentions.routes.ts");
    expect(mentions).toContain("if (!post || !post.isPublished || post.isDeleted) return;");
    expect(mentions).toContain("memberIds.has(mentioned.id)");
    expect(mentions).toContain("post.authorId !== viewerId");
  });
});
