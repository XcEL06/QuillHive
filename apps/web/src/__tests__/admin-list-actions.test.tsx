import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Ban, Eye } from "lucide-react";
import AdminActionMenu from "@/pages/admin/components/AdminActionMenu";

const componentsDir = join(process.cwd(), "src/pages/admin/components");
const read = (name: string) => readFileSync(join(componentsDir, name), "utf8");

// Admin Posts (AdminContent) and the funds sections (AdminRevenue,
// AdminReferrals) are owned by other slices and excluded here.
const EXCLUDED = new Set(["AdminContent.tsx", "AdminRevenue.tsx", "AdminReferrals.tsx"]);
const listComponents = readdirSync(componentsDir)
  .filter((name) => name.endsWith(".tsx") && !EXCLUDED.has(name));

describe("admin list actions are labelled, compact and menu-grouped", () => {
  it("menu trigger is a visible labelled button, not an icon alone", () => {
    const html = renderToStaticMarkup(
      <AdminActionMenu
        subject="@someone"
        actions={[
          { key: "inspect", label: "Inspect", icon: Eye, onSelect: () => {} },
          { key: "ban", label: "Ban indefinitely", icon: Ban, destructive: true, separatorBefore: true, onSelect: () => {} },
        ]}
      />,
    );
    expect(html).toContain("Actions");
    expect(html).toContain('aria-label="More actions for @someone"');
    expect(html).toContain('title="More actions for @someone"');
    expect(html).toContain("h-8");
    expect(html).toContain('aria-haspopup="menu"');
  });

  it("menu renders nothing when a row has no secondary actions", () => {
    expect(renderToStaticMarkup(<AdminActionMenu subject="x" actions={[]} />)).toBe("");
  });

  it("no admin list uses icon-only buttons", () => {
    for (const name of listComponents) {
      expect(read(name), name).not.toContain('size="icon"');
    }
  });

  it("crowded rows keep Inspect visible and group the rest in the menu", () => {
    for (const name of ["AdminUsers.tsx", "AdminGroups.tsx", "AdminOpportunities.tsx"]) {
      const source = read(name);
      expect(source, name).toContain("AdminActionMenu");
      expect(source, name).toContain('t("admin.inspect", "Inspect")');
    }
    // The old wall of per-row buttons in the users directory is gone.
    const users = read("AdminUsers.tsx");
    expect(users).not.toContain("minmax(0,300px)");
    expect(users).toContain("Ban indefinitely");
    expect(users).toContain("destructive: true");
  });

  it("refresh controls and switches carry visible or aria labels", () => {
    expect(read("AdminSupport.tsx")).toContain('t("ui.refresh", "Refresh")');
    expect(read("AdminChains.tsx")).toContain('aria-label={t("ui.refresh", "Refresh")}');
    expect(read("AdminFeatureFlags.tsx")).toContain("aria-label={`${metadata?.label");
    expect(read("AdminConsoleShell.tsx")).toContain('title={t("saved.clearSearch", "Clear search")}');
  });

  it("decision rows name the row they act on", () => {
    expect(read("AdminSpamReview.tsx")).toContain("aria-label={`${t(labelKey, fallback)}: @${flag.username}`}");
    expect(read("AdminTrust.tsx")).toContain('aria-label={`${t("ui.resolve", "Resolve")}:');
    expect(read("AdminScheduled.tsx")).toContain('t("admin.publishNow", "Publish now")}:');
    expect(read("AdminInsights.tsx")).toContain('aria-label={`${t("common.delete", "Delete")}:');
  });
});
