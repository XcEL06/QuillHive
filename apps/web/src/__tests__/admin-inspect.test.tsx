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

const adminDir = join(process.cwd(), "src", "pages", "admin");
const componentsDir = join(adminDir, "components");
const readComponent = (name: string) => readFileSync(join(componentsDir, name), "utf8");

describe("admin labels never leak raw enum values", () => {
  it("maps known roles, statuses and levels to proper names", () => {
    expect(adminLabel("super_admin")).toBe("Super admin");
    expect(adminLabel("pending_payment")).toBe("Awaiting payment");
    expect(adminLabel("new_voice")).toBe("New Voice");
    expect(adminLabel("in_progress")).toBe("In progress");
    expect(adminLabel("user")).toBe("Member");
  });

  it("de-snakes unknown values instead of showing the raw key", () => {
    expect(adminLabel("some_new_status")).toBe("Some new status");
    expect(adminLabel("creator_income_enabled")).toBe("Creator income enabled");
    expect(adminLabel(null)).toBe("—");
    expect(adminLabel("")).toBe("—");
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
      "AdminCommunications.tsx", "AdminMaster.tsx",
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
