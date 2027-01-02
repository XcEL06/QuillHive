import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { Gauge } from "lucide-react";
import {
  AdminPostList,
  formatAdminPostDate,
  matchesPostStatusFilter,
} from "@/pages/admin/components/AdminContent";
import AdminConsoleShell, {
  type AdminNavItem,
} from "@/pages/admin/components/AdminConsoleShell";

const post = {
  id: 42,
  title: "A very long post title that must truncate instead of pushing actions off a 360px screen",
  type: "article",
  isPublished: true,
  isDeleted: false,
  isArchived: false,
  moderationHiddenAt: null,
  distributionLimited: false,
  authorId: 7,
  authorUsername: "ada",
  authorDisplayName: "Ada Lovelace",
  createdAt: "2027-01-02T10:00:00.000Z",
};

function renderList(rows: any[], extra: Record<string, unknown> = {}) {
  return renderToStaticMarkup(
    <AdminPostList
      title="Posts (1)"
      subtitle="Open any post to inspect it inline, with moderation actions."
      rows={rows}
      emptyLabel="Nothing needs attention here."
      onInspect={() => {}}
      onInspectAuthor={() => {}}
      onBoost={() => {}}
      moderationEnabled
      onToggleHidden={() => {}}
      onLimitDistribution={() => {}}
      onDelete={() => {}}
      {...extra}
    />,
  );
}

describe("admin post rows", () => {
  it("shows title, author, type, date, id and status without opening the row", () => {
    const html = renderList([post]);
    expect(html).toContain("A very long post title");
    expect(html).toContain("Ada Lovelace @ada");
    expect(html).toContain("Article");
    expect(html).toContain(formatAdminPostDate(post.createdAt));
    expect(html).toContain("#42");
    expect(html).toContain("Published");
    // Title truncates; it never widens the row past the viewport.
    expect(html).toContain("truncate");
    expect(html).toContain("min-w-0");
  });

  it("every action is labelled with a tooltip and an aria-label naming the post", () => {
    const html = renderList([post]);
    for (const label of ["Inspect", "Boost", "Hide", "Limit reach", "Delete"]) {
      expect(html, label).toContain(`>${label}</button>`);
    }
    for (const aria of [
      "Inspect post:", "Boost post:", "Hide post:", "Limit reach for post:", "Delete post:",
      "Actions for post:", "Inspect author Ada Lovelace",
    ]) {
      expect(html, aria).toContain(`aria-label="${aria}`);
    }
    for (const hint of [
      "Inspect this post inside Admin",
      "Grant this post a free editorial boost",
      "Hide this post from everyone except staff",
      "Limit how far this post is distributed, without hiding it",
      "Permanently delete this post",
    ]) {
      expect(html, hint).toContain(`title="${hint}"`);
    }
    // No sr-only-only mystery buttons remain in the post list.
    expect(html).not.toContain("sr-only");
  });

  it("the lightning bolt means Boost only, never reach limiting", () => {
    const source = readFileSync(
      join(process.cwd(), "src", "pages", "admin", "components", "AdminContent.tsx"),
      "utf8",
    );
    const list = source.slice(source.indexOf("export function AdminPostList"));
    // One Zap in the row actions (Boost); the grant dialog keeps its own.
    expect(list.match(/<Zap/g)).toHaveLength(1);
    expect(list).toContain("<TrendingDown");
    expect(list).toContain("<TrendingUp");
    expect(list).not.toContain("Grant Boost</Button>");
    // admin.boost is "Boost {{v1}}" in the locale bundle; the plain
    // button label must not reuse that key or it renders the placeholder.
    expect(list).not.toContain('t("admin.boost",');
  });

  it("hidden and reach-limited posts offer Unhide and Restore reach", () => {
    const html = renderList([
      { ...post, moderationHiddenAt: "2027-01-02T11:00:00.000Z", distributionLimited: true },
    ]);
    expect(html).toContain(">Unhide</button>");
    expect(html).toContain(">Restore reach</button>");
    expect(html).toContain("Taken down");
    expect(html).not.toContain(">Hide</button>");
  });

  it("moderators without boost/moderation rights see only Inspect", () => {
    const html = renderList([post], {
      onBoost: undefined,
      moderationEnabled: false,
    });
    expect(html).toContain(">Inspect</button>");
    for (const label of ["Boost", "Hide", "Limit reach", "Delete"]) {
      expect(html, label).not.toContain(`>${label}</button>`);
    }
  });

  it("deleted posts keep Delete but lose Boost/Hide/Limit reach", () => {
    const html = renderList([{ ...post, isDeleted: true }]);
    expect(html).toContain("Deleted");
    expect(html).toContain(">Delete</button>");
    for (const label of ["Boost", "Hide", "Limit reach"]) {
      expect(html, label).not.toContain(`>${label}</button>`);
    }
  });

  it("untitled posts fall back to type and id; bad dates are omitted", () => {
    const html = renderList([{ ...post, title: null, createdAt: "not-a-date" }]);
    expect(html).toContain("Article #42");
    expect(html).not.toContain("Invalid Date");
    expect(formatAdminPostDate(null)).toBeNull();
    expect(formatAdminPostDate("nope")).toBeNull();
  });

  it("status filter matches each state exactly once", () => {
    const states = {
      published: post,
      draft: { ...post, isPublished: false },
      hidden: { ...post, moderationHiddenAt: "2027-01-02T11:00:00.000Z" },
      limited: { ...post, distributionLimited: true },
      archived: { ...post, isArchived: true },
      deleted: { ...post, isDeleted: true, moderationHiddenAt: "2027-01-02T11:00:00.000Z" },
    } as const;
    for (const [filter, row] of Object.entries(states)) {
      expect(matchesPostStatusFilter(row, filter as never), filter).toBe(true);
      expect(matchesPostStatusFilter(row, "all"), filter).toBe(true);
      for (const other of Object.keys(states)) {
        if (other !== filter) {
          expect(matchesPostStatusFilter(row, other as never), `${filter} vs ${other}`).toBe(false);
        }
      }
    }
  });

  it("search and status filter controls are labelled", () => {
    const source = readFileSync(
      join(process.cwd(), "src", "pages", "admin", "components", "AdminContent.tsx"),
      "utf8",
    );
    expect(source).toContain('aria-label={t("admin.searchPosts", "Search posts")}');
    expect(source).toContain("Filter posts on this page by status");
    expect(source).toContain("Showing {{v1}} of {{v2}} posts on this page");
  });
});

describe("admin header never wraps ADMIN", () => {
  it("breadcrumb word is nowrap and the back label yields on narrow phones", () => {
    const groups: readonly { label: string; items: readonly AdminNavItem[] }[] = [
      { label: "Content", items: [["content", "Posts & content", Gauge]] },
    ];
    const html = renderToStaticMarkup(
      <AdminConsoleShell
        groups={groups}
        activeTab="content"
        onSelectTab={() => {}}
        currentUser={{ role: "admin", displayName: "Admin" }}
        onBackToApp={() => {}}
        onLogout={() => {}}
      >
        <div>Posts</div>
      </AdminConsoleShell>,
    );
    expect(html).toContain('class="shrink-0 whitespace-nowrap">Admin</span>');
    expect(html).toContain("min-[420px]:inline");
    expect(html).toContain('aria-label="Back to QuillHive"');
  });
});
