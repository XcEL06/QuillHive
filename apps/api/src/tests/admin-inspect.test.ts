import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// admin.ts middleware imports the DB at module load; the permission
// matrix itself is pure.
vi.mock("@workspace/db", () => ({ db: {} }));
vi.mock("@workspace/db/schema", () => ({ usersTable: {} }));

import { hasPermission } from "../middleware/admin";

const adminRoutes = readFileSync(join(process.cwd(), "src", "routes", "admin.ts"), "utf8");

function handlerSource(startMarker: string, endMarker: string): string {
  const start = adminRoutes.indexOf(startMarker);
  const end = adminRoutes.indexOf(endMarker, start);
  expect(start, startMarker).toBeGreaterThan(-1);
  expect(end, endMarker).toBeGreaterThan(start);
  return adminRoutes.slice(start, end);
}

describe("inline inspection permissions", () => {
  it("moderators can inspect users and posts but cannot manage content", () => {
    expect(hasPermission({ role: "moderator" }, "view_users")).toBe(true);
    expect(hasPermission({ role: "moderator" }, "view_posts")).toBe(true);
    // Comment bodies in post inspection stay admin-only via manage_content.
    expect(hasPermission({ role: "moderator" }, "manage_content")).toBe(false);
    expect(hasPermission({ role: "admin" }, "manage_content")).toBe(true);
    expect(hasPermission({ role: "user" }, "view_users")).toBe(false);
    expect(hasPermission({ role: "user" }, "view_posts")).toBe(false);
  });

  it("inspect endpoints are permission-gated with the existing matrix", () => {
    expect(adminRoutes).toContain('router.get("/users/:id/inspect", requirePermission("view_users")');
    expect(adminRoutes).toContain('router.get("/posts/:id/inspect", requirePermission("view_posts")');
  });
});

describe("inline inspection audit + privacy", () => {
  const userInspect = handlerSource('router.get("/users/:id/inspect"', 'router.get("/posts/:id/inspect"');
  const postInspect = handlerSource('router.get("/posts/:id/inspect"', 'router.post("/posts/:id/flag"');

  it("every inspection read is audit-logged", () => {
    expect(userInspect).toContain('auditLog(viewer.id, "user_inspected", "user", id');
    expect(postInspect).toContain('auditLog(viewer.id, "post_inspected", "post", id');
  });

  it("private messages are never read by inspection", () => {
    for (const source of [userInspect, postInspect]) {
      expect(source).not.toContain("messagesTable");
      expect(source).not.toContain("conversationsTable");
      expect(source).not.toContain("conversationId");
    }
    // Message-target reports are excluded so DM content cannot leak
    // through a report reason either.
    expect(userInspect).toContain('ne(reportsTable.targetType, "message")');
  });

  it("user inspection masks email for moderators and gates deleted accounts", () => {
    expect(userInspect).toContain('viewer.role === "moderator" ? maskEmail(user.email) : user.email');
    expect(userInspect).toContain('user.isDeleted && viewer.role !== "super_admin"');
    // Explicit allow-list: no credential columns are selected.
    expect(userInspect).not.toContain("passwordHash");
    expect(userInspect).not.toContain("twoFactorSecret");
    expect(userInspect).not.toContain("signupIpHash");
  });

  it("post inspection hides deleted/draft/private posts from moderators and gates comment bodies", () => {
    expect(postInspect).toContain("canStaffReadPost(viewer.role, post)");
    expect(postInspect).toContain('hasPermission(viewer, "manage_content")');
    expect(postInspect).toContain("commentsVisible: canSeeComments");
  });

  it("user inspection returns profile, posts, activity, trust and status inputs", () => {
    for (const marker of [
      "activity:", "publishedPosts", "lastPostAt", "reportsAgainst",
      "strikes", "trustScore", "followersCount", "groupsJoined",
    ]) {
      expect(userInspect, marker).toContain(marker);
    }
  });

  it("post inspection returns full evidence: content, media, author, reports", () => {
    for (const marker of [
      "content: postsTable.content", "imageUrl", "attachments",
      "authorUsername", "authorTrust", "groupName", "engagement:", "reports,",
    ]) {
      expect(postInspect, marker).toContain(marker);
    }
  });

  it("reported private-message bodies are not selected by the reports endpoint", () => {
    const reports = handlerSource('router.get("/reports"', 'router.post("/reports"');
    expect(reports).not.toContain("messagesTable.content");
    expect(reports).not.toContain("conversationId: messagesTable.conversationId");
    expect(reports).toContain("message_reports_viewed");
  });
});
