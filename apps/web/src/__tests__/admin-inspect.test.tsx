import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { Gauge } from "lucide-react";
import { accountStatusLabel, adminLabel, postStatusLabel } from "@/pages/admin/components/adminLabels";
import AdminConsoleShell, {
  ADMIN_SECTION_DESCRIPTIONS,
  type AdminNavItem,
  type AdminTabKey,
} from "@/pages/admin/components/AdminConsoleShell";
import { inspectTargetForReference, normalizeInspectData } from "@/pages/admin/components/AdminInspectDrawer";

const adminDir = join(process.cwd(), "src", "pages", "admin");
const componentsDir = join(adminDir, "components");
const readComponent = (name: string) => readFileSync(join(componentsDir, name), "utf8");

describe("admin labels never leak raw enum values", () => {
  it("maps known roles, statuses and levels to proper names", () => {
    expect(adminLabel("super_admin")).toBe("Admin");
    expect(adminLabel("pending_payment")).toBe("Awaiting payment");
    expect(adminLabel("new_voice")).toBe("New Voice");
    expect(adminLabel("in_progress")).toBe("In progress");
    expect(adminLabel("user")).toBe("Member");
  });

  it("de-snakes unknown values instead of showing the raw key", () => {
    expect(adminLabel("some_new_status")).toBe("Some new status");
    expect(adminLabel("creator_income_enabled")).toBe("Creator income enabled");
    expect(adminLabel(null)).toBe("-");
    expect(adminLabel("")).toBe("-");
  });

  it("derives account and post status in plain words", () => {
    expect(accountStatusLabel({ isBanned: true, bannedUntil: new Date(Date.now() + 86_400_000) }))
      .toBe("Temporarily restricted");
    expect(accountStatusLabel({ isBanned: true })).toBe("Banned");
    expect(accountStatusLabel({})).toBe("Active");
    expect(postStatusLabel({ moderationHiddenAt: new Date() })).toBe("Taken down");
    expect(postStatusLabel({ isPublished: true, distributionLimited: true }))
      .toBe("Published · distribution limited");
    expect(postStatusLabel({ isPublished: false })).toBe("Draft");
  });
});

describe("admin section hierarchy", () => {
  it("every section has a one-line description", () => {
    const tabs: AdminTabKey[] = [
      "dashboard", "users", "referrals", "content", "groups", "opportunities",
      "revenue", "trust", "chains", "scheduled", "features", "settings",
      "monitoring", "languages", "support", "communications", "spamReview",
      "insights", "master",
    ];
    for (const tab of tabs) {
      expect(ADMIN_SECTION_DESCRIPTIONS[tab], tab).toBeTruthy();
      expect(ADMIN_SECTION_DESCRIPTIONS[tab].length, tab).toBeLessThan(110);
    }
  });

  it("shell shows the section description and guards against horizontal clipping", () => {
    const groups: readonly { label: string; items: readonly AdminNavItem[] }[] = [
      { label: "Overview", items: [["dashboard", "Dashboard", Gauge]] },
    ];
    const html = renderToStaticMarkup(
      <AdminConsoleShell
        groups={groups}
        activeTab="dashboard"
        onSelectTab={() => {}}
        currentUser={{ role: "super_admin", displayName: "Admin" }}
        onBackToApp={() => {}}
        onLogout={() => {}}
      >
        <div>Admin content</div>
      </AdminConsoleShell>,
    );
    expect(html).toContain(ADMIN_SECTION_DESCRIPTIONS.dashboard);
    // Leaving Admin is visible in the header (phone included, where the
    // sidebar is behind the menu), not only buried in the sidebar.
    expect(html).toContain("Back to QuillHive");
    expect(html).toContain("overflow-x-clip");
    // Role label lives in the (closed) account menu; raw value must not render.
    expect(html).not.toContain("super_admin");
  });

  it("non-staff redirect replaces history instead of trapping the back button", () => {
    const source = readFileSync(join(adminDir, "Admin.tsx"), "utf8");
    expect(source).toContain('<Redirect replace to="/" />');
  });
});

describe("inline inspection stays inside Admin", () => {
  it("drawer fetches the inspect endpoints and shows no private messages", () => {
    const drawer = readComponent("AdminInspectDrawer.tsx");
    expect(drawer).toContain("/inspect`");
    expect(drawer).toContain("Private messages are never shown");
    expect(drawer).not.toMatch(/href=\{?`?\/(profile|post)\//);
    expect(drawer).not.toContain("messagesTable");
    expect(drawer).not.toContain("conversationId");
    // Full evidence + actions, not a summary alone.
    for (const marker of [
      "Full content (evidence)", "Activity summary", "Recent posts",
      "Reports against this account", "Ban indefinitely", "Take down",
      "Inspect author", "w-full", "sm:max-w-xl",
    ]) {
      expect(drawer, marker).toContain(marker);
    }
  });

  it("user/post surfaces open the drawer instead of leaving to the app", () => {
    for (const file of [
      "AdminUsers.tsx", "AdminContent.tsx", "AdminTrust.tsx", "AdminSpamReview.tsx",
      "AdminReferrals.tsx", "AdminScheduled.tsx", "AdminRevenue.tsx",
      "AdminInsights.tsx", "AdminSupport.tsx", "AdminOpportunities.tsx",
      "AdminCommunications.tsx", "AdminMaster.tsx", "AdminGroups.tsx",
      "AdminDashboard.tsx", "AdminMonitoring.tsx", "AdminChains.tsx",
    ]) {
      expect(readComponent(file), file).toContain("AdminInspectDrawer");
    }
  });

  it("no admin component links out to a profile or post page", () => {
    for (const file of readdirSync(componentsDir).filter((name) => name.endsWith(".tsx"))) {
      const source = readComponent(file);
      expect(source, file).not.toMatch(/href=\{`\/profile\//);
      expect(source, file).not.toMatch(/href=\{`\/post\//);
      expect(source, file).not.toContain("Open profile");
      expect(source, file).not.toContain("Open post page");
    }
  });

  it("reported private-message content is not rendered anywhere in Admin", () => {
    const content = readComponent("AdminContent.tsx");
    expect(content).toContain("Private-message content is never shown in Admin");
    expect(content).not.toContain("target.content}</p>\n    </div>;\n  }\n  if (report.targetType === \"user\")");
  });
});

describe("no admin surface links out to app content", () => {
  const componentFiles = () =>
    readdirSync(componentsDir).filter((name) => name.endsWith(".tsx"));

  it("no component links to a profile, post, group, opportunity or other app page", () => {
    for (const file of componentFiles()) {
      const source = readComponent(file);
      // Any href into the member app (template or literal) is a leak:
      // user/post/group/opportunity viewing happens in the drawer.
      expect(source, file).not.toMatch(/href=\{?`?\/(profile|u|post|g|groups|opportunities|jobs|workspace|library|messages|network|explore|chains|series|portfolio)\b/);
      expect(source, file).not.toMatch(/href="\/(profile|u|post|g|groups|opportunities|jobs|workspace|library|messages)\b/);
      expect(source, file).not.toContain("Open in a new tab");
      expect(source, file).not.toContain("in a new tab`}");
    }
  });

  it("the only new-tab/external exits are labelled off-platform destinations", () => {
    for (const file of componentFiles()) {
      const source = readComponent(file);
      if (file === "AdminRevenue.tsx") {
        // Advertiser destination: off-platform evidence, labelled, and
        // new-tab so Admin stays where it was.
        expect(source).toContain("Advertiser destination (external site, opens in a new tab)");
        expect(source.match(/target="_blank"/g)).toHaveLength(1);
        continue;
      }
      expect(source, file).not.toContain('target="_blank"');
      if (file !== "AdminInspectDrawer.tsx") {
        expect(source, file).not.toContain("window.open");
      }
    }
    // Drawer: external evidence links only, noopener, and in-app links
    // are intercepted into the drawer instead of navigating away.
    const drawer = readComponent("AdminInspectDrawer.tsx");
    expect(drawer).toContain("handleContentLinkClick");
    expect(drawer).toContain('window.open(url.href, "_blank", "noopener,noreferrer")');
    expect(drawer).toContain("url.origin !== window.location.origin");
  });

  it("group and opportunity rows open the drawer with their record", () => {
    expect(readComponent("AdminGroups.tsx")).toContain('kind: "group", id: group.id, snapshot: group');
    expect(readComponent("AdminOpportunities.tsx")).toContain('kind: "opportunity", id: opportunity.id, snapshot: opportunity');
    const drawer = readComponent("AdminInspectDrawer.tsx");
    for (const marker of ["Inspect group", "Inspect opportunity", "Inspect creator", "Full description (evidence)"]) {
      expect(drawer, marker).toContain(marker);
    }
  });

  it("log/report references map to drawer targets, private messages excluded", () => {
    expect(inspectTargetForReference("user", 7)).toEqual({ kind: "user", id: 7 });
    expect(inspectTargetForReference("post", 7)).toEqual({ kind: "post", id: 7 });
    expect(inspectTargetForReference("group", 7)).toEqual({ kind: "group", id: 7 });
    expect(inspectTargetForReference("job", 7)).toEqual({ kind: "opportunity", id: 7 });
    expect(inspectTargetForReference("opportunity", 7)).toEqual({ kind: "opportunity", id: 7 });
    expect(inspectTargetForReference("message", 7)).toBeNull();
    expect(inspectTargetForReference("comment", 7)).toBeNull();
    expect(inspectTargetForReference("settings", 7)).toBeNull();
    expect(inspectTargetForReference("user", null)).toBeNull();
    expect(inspectTargetForReference("user", 0)).toBeNull();
    expect(inspectTargetForReference(null, 7)).toBeNull();
  });
});

describe("leaving Admin for QuillHive", () => {
  it("every exit is the same in-app route home, never a new tab or reload", () => {
    const shell = readComponent("AdminConsoleShell.tsx");
    expect(shell).not.toContain('target="_blank"');
    expect(shell).not.toMatch(/href="\//);
    // Exactly one back-to-app arrow (the header). Sidebar and account
    // menu duplicates were removed (Emmanuel 2027-01-02): one back
    // button per page, Admin included.
    expect(shell.match(/onClick=\{onBackToApp\}/g)?.length).toBe(1);
    expect(shell.match(/<ArrowLeft/g)?.length).toBe(1);
    const admin = readFileSync(join(adminDir, "Admin.tsx"), "utf8");
    // Push (not replace) so Back returns to the admin section, and the
    // SPA route change preserves the signed-in session.
    expect(admin).toContain('const backToApp = () => setLocation("/");');
    expect(admin).not.toContain('setLocation("/", { replace: true })');
  });
});


describe("inspect payload guards (old API shapes never crash the drawer)", () => {
  it("wraps a bare post record so post.title is safe", () => {
    const data = normalizeInspectData("post", { id: 7, title: null, content: "hello", type: "article" });
    expect(data.post.id).toBe(7);
    expect(data.post.title ?? "fallback").toBe("fallback");
    expect(data.reports).toEqual([]);
  });
  it("wraps a bare user record and defaults collections", () => {
    const data = normalizeInspectData("user", { id: 3, username: "ada", displayName: "Ada" });
    expect(data.user.username).toBe("ada");
    expect(data.posts).toEqual([]);
    expect(data.trustScore).toEqual({});
  });
  it("accepts profile/job/opportunity wrappers", () => {
    expect(normalizeInspectData("user", { profile: { id: 1, username: "x" } }).user.id).toBe(1);
    expect(normalizeInspectData("opportunity", { job: { id: 2, title: "Work" } }).record.title).toBe("Work");
    expect(normalizeInspectData("group", { group: { id: 4, name: "Hive" } }).record.name).toBe("Hive");
  });
  it("returns null for unusable payloads instead of throwing on .title", () => {
    expect(normalizeInspectData("post", null)).toBeNull();
    expect(normalizeInspectData("post", {})).toBeNull();
    expect(normalizeInspectData("user", { error: "nope" })).toBeNull();
    expect(normalizeInspectData("opportunity", undefined)).toBeNull();
  });
  it("drawer has a local error boundary, not a whole-page crash", () => {
    const src = readComponent("AdminInspectDrawer.tsx");
    expect(src).toContain("DrawerErrorBoundary");
    expect(src).toContain("getDerivedStateFromError");
    expect(src).toContain("normalizeInspectData(item.kind, raw)");
  });
});
