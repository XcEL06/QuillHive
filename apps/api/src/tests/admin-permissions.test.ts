import { describe, expect, it, vi } from "vitest";

// admin.ts middleware imports the DB at module load; the permission
// matrix itself is pure.
vi.mock("@workspace/db", () => ({ db: {} }));
vi.mock("@workspace/db/schema", () => ({ usersTable: {} }));

import { hasPermission, ROLE_PERMISSIONS } from "../middleware/admin";
import { maskEmail, canModerateTarget, clusterAccounts, bucketReports, parsePageParams } from "../features/admin/admin.logic";
import { parseFeatureFlagUpdates, SUPER_ADMIN_ONLY_FEATURE_FLAGS } from "../lib/featureFlags";

describe("admin permission matrix", () => {
  it("moderators can moderate but have no admin-wide reach", () => {
    for (const perm of ["view_reports", "resolve_reports", "dismiss_reports", "view_users", "view_posts", "warn_user", "shadowban_user"]) {
      expect(hasPermission({ role: "moderator" }, perm)).toBe(true);
    }
    for (const perm of [
      "ban_user", "delete_user", "manage_users", "delete_post", "unpublish_post",
      "view_analytics", "view_logs", "manage_settings", "manage_boosts",
      "manage_support", "manage_groups", "manage_jobs", "manage_content",
      "manage_moderation", "manage_blocked_emails", "manage_ads", "manage_payments",
      "view_payment_history",
    ]) {
      expect(hasPermission({ role: "moderator" }, perm)).toBe(false);
    }
  });

  it("admins get operational permissions but not the super-admin wildcard", () => {
    expect(hasPermission({ role: "admin" }, "ban_user")).toBe(true);
    expect(hasPermission({ role: "admin" }, "manage_payments")).toBe(true);
    expect(hasPermission({ role: "admin" }, "anything_at_all")).toBe(false);
    expect(ROLE_PERMISSIONS.admin).not.toContain("*");
  });

  it("super admins have every permission and plain users none", () => {
    expect(hasPermission({ role: "super_admin" }, "anything_at_all")).toBe(true);
    expect(hasPermission({ role: "user" }, "view_users")).toBe(false);
    expect(hasPermission({ role: "unknown" }, "view_users")).toBe(false);
  });
});

describe("canModerateTarget", () => {
  it("protects super admins from everyone and admins from non-super staff", () => {
    expect(canModerateTarget("admin", "super_admin")).toBe(false);
    expect(canModerateTarget("super_admin", "super_admin")).toBe(false);
    expect(canModerateTarget("moderator", "admin")).toBe(false);
    expect(canModerateTarget("admin", "admin")).toBe(false);
    expect(canModerateTarget("super_admin", "admin")).toBe(true);
    expect(canModerateTarget("moderator", "user")).toBe(true);
    expect(canModerateTarget("moderator", "moderator")).toBe(true);
  });
});

describe("maskEmail", () => {
  it("hides the local part but keeps the domain for triage", () => {
    expect(maskEmail("emmanuel@example.com")).toBe("e***@example.com");
    expect(maskEmail("a@b.co")).toBe("a***@b.co");
    expect(maskEmail(null)).toBeNull();
    expect(maskEmail("not-an-email")).toBe("***");
  });
});

describe("parseFeatureFlagUpdates", () => {
  it("accepts boolean updates from admins for ordinary flags", () => {
    expect(parseFeatureFlagUpdates({ gallery_enabled: true }, "admin"))
      .toEqual({ ok: true, updates: [["gallery_enabled", true]] });
  });

  it("rejects unknown keys instead of silently ignoring them", () => {
    const result = parseFeatureFlagUpdates({ gallery_enabled: true, nope: true }, "super_admin");
    expect(result.ok).toBe(false);
  });

  it('rejects truthy strings so "false" cannot enable a flag', () => {
    expect(parseFeatureFlagUpdates({ gallery_enabled: "false" }, "super_admin").ok).toBe(false);
    expect(parseFeatureFlagUpdates({ gallery_enabled: 1 }, "super_admin").ok).toBe(false);
  });

  it("rejects empty and non-object bodies", () => {
    expect(parseFeatureFlagUpdates({}, "super_admin").ok).toBe(false);
    expect(parseFeatureFlagUpdates(null, "super_admin").ok).toBe(false);
    expect(parseFeatureFlagUpdates([true], "super_admin").ok).toBe(false);
  });

  it("reserves platform-wide flags for super admins", () => {
    for (const key of ["maintenance_mode", "passkey_enabled", "creator_income_enabled", "ads_enabled", "registration_open"]) {
      expect(SUPER_ADMIN_ONLY_FEATURE_FLAGS.has(key)).toBe(true);
      expect(parseFeatureFlagUpdates({ [key]: true }, "admin").ok).toBe(false);
      expect(parseFeatureFlagUpdates({ [key]: true }, "super_admin").ok).toBe(true);
    }
  });
});

describe("clusterAccounts", () => {
  const at = (id: number, hours: number) => ({ id, createdAt: new Date(hours * 3_600_000) });

  it("finds a later cluster hidden behind sparse early accounts", () => {
    const clusters = clusterAccounts([at(1, 0), at(2, 30), at(3, 31), at(4, 32)]);
    expect(clusters.map((c) => c.map((a) => a.id))).toEqual([[2, 3, 4]]);
  });

  it("does not recount accounts from an earlier window", () => {
    const clusters = clusterAccounts([at(1, 0), at(2, 1), at(3, 2), at(4, 25), at(5, 26), at(6, 27)]);
    expect(clusters.map((c) => c.map((a) => a.id))).toEqual([[1, 2, 3], [4, 5, 6]]);
  });

  it("requires at least three accounts in 24 hours", () => {
    expect(clusterAccounts([at(1, 0), at(2, 23)])).toEqual([]);
    expect(clusterAccounts([at(1, 0), at(2, 12), at(3, 25)])).toEqual([]);
  });
});

describe("bucketReports", () => {
  it("does not spill high-priority overflow into the low bucket", () => {
    const reports = [
      ...Array.from({ length: 60 }, () => ({ priority: "urgent", reason: "x" })),
      { priority: "low", reason: "y" },
    ];
    const buckets = bucketReports(reports);
    expect(buckets.high).toHaveLength(50);
    expect(buckets.low).toHaveLength(1);
    expect(buckets.medium).toHaveLength(0);
  });

  it("treats AI-high reports as high priority", () => {
    const buckets = bucketReports([{ priority: "normal", reason: "[AI:HIGH] spam" }]);
    expect(buckets.high).toHaveLength(1);
  });
});

describe("parsePageParams", () => {
  it("clamps negative and oversized values", () => {
    expect(parsePageParams({ page: "-3", limit: "100000" })).toEqual({ page: 1, limit: 100, offset: 0 });
    expect(parsePageParams({ page: "3", limit: "25" })).toEqual({ page: 3, limit: 25, offset: 50 });
    expect(parsePageParams({})).toEqual({ page: 1, limit: 50, offset: 0 });
    expect(parsePageParams({ page: "abc", limit: "0" })).toEqual({ page: 1, limit: 50, offset: 0 });
  });
});
