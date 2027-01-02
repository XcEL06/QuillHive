import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("tab bars: one scroll row, compact pills, no grey box", () => {
  it("shared TabsList never wraps and has no muted container", () => {
    const tabs = read("src/components/ui/tabs.tsx");
    expect(tabs).toContain("flex-nowrap");
    expect(tabs).toContain("overflow-x-auto");
    expect(tabs).toContain("bg-transparent");
    expect(tabs).not.toContain("flex-wrap");
    expect(tabs).not.toContain("bg-muted p-1");
    expect(tabs).toContain("rounded-full");
    expect(tabs).toContain("data-[state=active]:bg-primary");
  });

  it("no page tab bar wraps or uses a grid/grey container", () => {
    for (const rel of [
      "src/pages/workspace/Workspace.tsx",
      "src/pages/workspace/CollaboratePanel.tsx",
      "src/pages/workspace/JobsPanel.tsx",
      "src/pages/profile/Profile.tsx",
      "src/pages/groups/Groups.tsx",
      "src/pages/search/Search.tsx",
      "src/pages/explore/Explore.tsx",
      "src/pages/library/Library.tsx",
      "src/pages/notifications/Notifications.tsx",
      "src/pages/network/Network.tsx",
    ]) {
      const src = read(rel);
      const tabLines = src.split("\n").filter((l) => l.includes("TabsList") || l.includes('role="tablist"'));
      for (const line of tabLines) {
        expect(line, rel).not.toContain("flex-wrap");
        expect(line, rel).not.toContain("grid-cols");
        expect(line, rel).not.toContain("bg-muted");
      }
    }
  });
});
