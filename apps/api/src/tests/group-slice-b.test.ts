import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  canViewGroupMetadata,
  groupNotificationAllowed,
  isPrivateGroup,
  normalizeGroupRole,
  resolveGroupNotificationPrefs,
  shapeGroupCard,
  shapeGroupPostCard,
  validateGroupSlug,
  warnLadderNextAction,
} from "../features/groups/groupCard";
import { notArchivedGroupCondition, postVisibilityCondition, publicPostCondition } from "../features/posts/postVisibility";
import { applyFeedDiversity } from "../features/posts/feedDiversity";
import { canViewChain } from "../features/chains/chains.logic";

const dialect = new PgDialect();
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("private group metadata (P0 leak)", () => {
  const priv = { privacy: "private", type: "private", isArchived: false, creatorId: 1 };
  it("hides private groups from non-members and logged-out viewers", () => {
    expect(isPrivateGroup(priv)).toBe(true);
    expect(canViewGroupMetadata(priv, { isMember: false, isCreator: false })).toBe(false);
    expect(canViewGroupMetadata(priv, { isMember: true, isCreator: false })).toBe(true);
    expect(canViewGroupMetadata(priv, { isMember: false, isCreator: true })).toBe(true);
    expect(canViewGroupMetadata({ privacy: "open", type: "secret" }, { isMember: false, isCreator: false })).toBe(false);
  });
  it("keeps open/public groups readable and archived groups members-only", () => {
    expect(canViewGroupMetadata({ privacy: "open", type: "public" }, { isMember: false, isCreator: false })).toBe(true);
    expect(canViewGroupMetadata({ privacy: "public", type: "private" }, { isMember: false, isCreator: false })).toBe(true);
    expect(canViewGroupMetadata({ privacy: "open", type: "public", isArchived: true }, { isMember: false, isCreator: false })).toBe(false);
    expect(canViewGroupMetadata({ privacy: "open", type: "public", isArchived: true }, { isMember: true, isCreator: false })).toBe(true);
  });
  it("GET group route 404s private metadata instead of leaking it", () => {
    const src = read("../routes/groups.ts");
    expect(src).toContain("isPrivateGroup(group) || group.isArchived");
    expect(src).toContain("canonicalSlug");
  });
});

describe("archived-group distribution exclusion (P0 leak)", () => {
  it("notArchivedGroupCondition excludes archived/deleted groups", () => {
    const q = dialect.sqlToQuery(notArchivedGroupCondition());
    expect(q.sql).toContain("is_archived = false");
    expect(q.sql).toContain("is_deleted = false");
  });
  it("public condition (trending/sitemap/OG) excludes archived groups", () => {
    const q = dialect.sqlToQuery(publicPostCondition());
    expect(q.sql).toContain("distribution_group.is_archived = false");
  });
  it("secret-group posts are members-only in post visibility", () => {
    const anon = dialect.sqlToQuery(postVisibilityCondition(null));
    const member = dialect.sqlToQuery(postVisibilityCondition(42));
    expect(anon.sql).toContain("visibility_group.type <> 'secret'");
    expect(member.sql).toContain("visibility_group.type <> 'secret'");
  });
  it("feed/search/profile queries apply the archived-group condition", () => {
    expect(read("../features/posts/post.controller.ts")).toContain("notArchivedGroupCondition()");
    expect(read("../features/posts/post.service.ts")).toContain("notArchivedGroupCondition()");
    expect(read("../features/discovery/discovery.service.ts")).toContain("notArchivedGroupCondition()");
    const profile = read("../features/profiles/profile.controller.ts");
    expect(profile).toContain("notArchivedGroupCondition()");
    // recentPosts deleted/archived/moderation filters
    expect(profile).toContain("moderationHiddenAt} IS NULL");
  });
  it("comments are locked on archived group posts", () => {
    const src = read("../features/posts/post.controller.ts");
    expect(src).toContain("locked for comments");
  });
});

describe("group card payload", () => {
  it("shapes group {id,name,slug,avatarUrl,privacy}", () => {
    expect(shapeGroupCard({ id: 3, name: "Writers", slug: "writers", avatarUrl: null, iconImage: "i.png", privacy: "open" }, true))
      .toEqual({ id: 3, name: "Writers", slug: "writers", avatarUrl: "i.png", privacy: "open", isMember: true });
  });
  it("member role stays member, never moderator", () => {
    expect(normalizeGroupRole("member")).toBe("member");
    expect(normalizeGroupRole(undefined)).toBe("member");
    expect(normalizeGroupRole("moderator")).toBe("moderator");
    const card = shapeGroupPostCard(
      { type: "discussion", isPinned: false, isAnnouncement: false },
      { authorRole: "member", viewerId: 9 },
    );
    expect(card?.authorRole).toBe("member");
  });
  it("poll payload carries inline-voting data without voter ids", () => {
    const card = shapeGroupPostCard(
      {
        type: "poll", isPinned: true, isAnnouncement: false,
        poll: { options: ["A", "B"], endsAt: null, allowMultiple: false, votes: { "0": [9, 10], "1": [11] } },
      },
      { authorRole: "admin", viewerId: 9 },
    );
    expect(card?.pinned).toBe(true);
    expect(card?.poll).toEqual({
      options: ["A", "B"], endsAt: null, allowMultiple: false,
      voteCounts: [2, 1], totalVotes: 3, myVotes: [0],
    });
    expect(JSON.stringify(card)).not.toContain("10");
  });
  it("question/announcement data rides along", () => {
    const q = shapeGroupPostCard(
      { type: "question", question: { isAnswered: true, bestAnswerId: 5 } },
      { authorRole: "owner", viewerId: null },
    );
    expect(q?.question).toEqual({ isAnswered: true, bestAnswerId: 5 });
    const a = shapeGroupPostCard({ type: "announcement", isAnnouncement: true }, { viewerId: null });
    expect(a?.isAnnouncement).toBe(true);
  });
});

describe("per-group notification prefs", () => {
  it("defaults on, mute suppresses announcement + digest only", () => {
    const def = resolveGroupNotificationPrefs(null);
    expect(def).toEqual({ muted: false, announcements: true, digest: true });
    expect(groupNotificationAllowed(def, "group_announcement")).toBe(true);
    const muted = resolveGroupNotificationPrefs({ muted: true });
    expect(groupNotificationAllowed(muted, "group_announcement")).toBe(false);
    expect(groupNotificationAllowed(muted, "group_digest")).toBe(false);
    expect(groupNotificationAllowed(muted, "system")).toBe(true);
    const noDigest = resolveGroupNotificationPrefs({ digest: false });
    expect(groupNotificationAllowed(noDigest, "group_digest")).toBe(false);
    expect(groupNotificationAllowed(noDigest, "group_announcement")).toBe(true);
  });
  it("notification service enforces group prefs centrally", () => {
    const src = read("../features/notifications/notification.service.ts");
    expect(src).toContain("groupNotificationAllowed");
    expect(src).toContain("groupNotificationPrefsTable");
  });
});

describe("warn ladder + slug rules", () => {
  it("ladder suggests warn, then mute, then ban", () => {
    expect(warnLadderNextAction(1)).toBe("warn");
    expect(warnLadderNextAction(2)).toBe("mute");
    expect(warnLadderNextAction(3)).toBe("ban");
    expect(warnLadderNextAction(9)).toBe("ban");
  });
  it("clean slugs only; reserved and numeric refused", () => {
    expect(validateGroupSlug("Writers-Hive")).toEqual({ ok: true, slug: "writers-hive" });
    expect(validateGroupSlug("admin").ok).toBe(false);
    expect(validateGroupSlug("12345").ok).toBe(false);
    expect(validateGroupSlug("bad slug!").ok).toBe(false);
    expect(validateGroupSlug("ab").ok).toBe(false);
    expect(validateGroupSlug("-lead").ok).toBe(false);
  });
});

describe("home feed group cap", () => {
  it("soft-caps a group at 2 per page, overflow only fills a short page", () => {
    const items = [
      ...Array.from({ length: 5 }, (_, i) => ({ id: i + 1, authorId: 100 + i, groupId: 7 })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: 10 + i, authorId: 200 + i, groupId: null })),
    ];
    const page = applyFeedDiversity(items, 6, new Set(), { groupCap: 2 });
    expect(page.filter((p) => p.groupId === 7)).toHaveLength(2);
    expect(page).toHaveLength(6);
    const short = applyFeedDiversity(items.slice(0, 5), 5, new Set(), { groupCap: 2 });
    expect(short).toHaveLength(5);
  });
});

describe("chains private invitee ACL + hidden", () => {
  const priv = { isPublic: false, creatorId: 1, isHidden: false };
  it("private chain: creator and invitees only", () => {
    expect(canViewChain(priv, 2)).toBe(false);
    expect(canViewChain(priv, 2, { isInvitee: true })).toBe(true);
    expect(canViewChain(priv, 1)).toBe(true);
    expect(canViewChain(priv, null, { isInvitee: true })).toBe(false);
  });
  it("hidden chain: creator/admin only, invitees locked out", () => {
    const hidden = { isPublic: true, creatorId: 1, isHidden: true };
    expect(canViewChain(hidden, 2)).toBe(false);
    expect(canViewChain(hidden, 2, { isInvitee: true })).toBe(false);
    expect(canViewChain(hidden, 1)).toBe(true);
    expect(canViewChain(hidden, 2, { isAdmin: true })).toBe(true);
  });
});

describe("library pre-moderation + migration 0079", () => {
  it("new submissions start pending", () => {
    const src = read("../features/library/library.routes.ts");
    expect(src).toContain('moderationStatus: "pending"');
    expect(src).toContain("pending_review");
    expect(src).toContain("/admin/queue");
  });
  it("migration is additive and covers group + expansion tables", () => {
    const sql = read("../../../../packages/utils/db/drizzle/0079_group_backend.sql");
    for (const table of ["group_notification_prefs", "group_slug_history", "group_member_warnings", "chain_invites"]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
    }
    expect(sql).toContain("moderation_status");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });
});
