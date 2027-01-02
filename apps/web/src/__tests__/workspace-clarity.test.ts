import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { humanizeValue, jobTypeLabel, statusLabel } from "../pages/workspace/labels";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "ja", "ko", "pt", "zh"];
const SECTION_KEYS = [
  "sectionWork",
  "sectionApplications",
  "sectionTalent",
  "sectionServices",
  "sectionReviews",
  "sectionCollaborate",
  "sectionRooms",
] as const;

describe("Workspace clarity (Emmanuel 2027-01-01)", () => {
  it("every section has a plain name and a one-line meaning in every locale", () => {
    for (const locale of LOCALES) {
      const bundle = JSON.parse(read(`public/locales/${locale}.json`));
      const workspace = bundle.workspace;
      expect(workspace.subtitle, `${locale} subtitle`).toBeTruthy();
      for (const key of SECTION_KEYS) {
        expect(workspace[key], `${locale} ${key}`).toBeTruthy();
        // CJK says the same in far fewer characters.
        expect(String(workspace[key]).length, `${locale} ${key} explains`).toBeGreaterThan(15);
      }
      for (const key of ["tabApplications", "tabReviews", "tabRooms", "sectionsLabel"]) {
        expect(workspace[key], `${locale} ${key}`).toBeTruthy();
      }
    }
  });

  it("tab bar uses full labels and scrolls on phones instead of squeezing", () => {
    const page = read("src/pages/workspace/Workspace.tsx");
    const tabs = read("src/components/ui/tabs.tsx");
    expect(tabs).toContain("overflow-x-auto");
    expect(tabs).toContain("flex-nowrap");
    expect(tabs).toContain("shrink-0");
    expect(page).not.toContain("grid-cols-6");
    expect(page).not.toContain("grid-cols-7");
    // No abbreviated mobile-only labels.
    expect(page).not.toContain("tabWorkShort");
    expect(page).not.toContain("tabCollabShort");
    // Active section guide is rendered from the same SECTIONS list.
    expect(page).toContain("active.descriptionKey");
    for (const key of SECTION_KEYS) expect(page).toContain(`workspace.${key}`);
  });

  it("enum values render as plain words, never raw keys", () => {
    expect(jobTypeLabel("micro_contract")).toBe("Contract");
    expect(jobTypeLabel("syndicate_funding")).toBe("Funding");
    expect(statusLabel("counter_offered")).toBe("Counter-offer sent");
    expect(statusLabel("bank_transfer")).toBe("Bank transfer");
    expect(statusLabel("open_to_opportunities")).toBe("Open to opportunities");
    expect(humanizeValue("some_new_status")).toBe("Some new status");
    expect(statusLabel(undefined)).toBe("");
  });

  it("no Workspace surface shows raw values, HTTP codes or browser alerts", () => {
    const files = [
      "JobsPanel.tsx",
      "ApplicationsPanel.tsx",
      "TalentPanel.tsx",
      "CollaboratePanel.tsx",
      "ServicesPanel.tsx",
      "RoomsPanel.tsx",
      "InviteToJob.tsx",
      "OpportunityDetail.tsx",
    ];
    for (const file of files) {
      const src = read(`src/pages/workspace/${file}`);
      expect(src, file).not.toMatch(/Request failed \(\$\{/);
      expect(src, file).not.toMatch(/Could not load[^(]*\(\$\{[^}]*status/);
      expect(src, file).not.toContain("alert(");
      expect(src, file).not.toContain(">{job.type}</Badge>");
      expect(src, file).not.toContain(">{status}</span>");
      expect(src, file).not.toContain("{request.status}");
      expect(src, file).not.toContain("{request.method}");
    }
  });

  it("Collaborate load failure is an error with retry, not a fake empty state", () => {
    const panel = read("src/pages/workspace/CollaboratePanel.tsx");
    expect(panel).toContain("loadError");
    expect(panel).toContain("!loading && !loadError && collabReceived.length === 0");
    expect(panel).not.toContain("Failed to load collaborate data");
    expect(panel).not.toContain(".catch(() => ({ requests: [] }))");
  });

  it("empty states name the next step", () => {
    expect(read("src/pages/workspace/ApplicationsPanel.tsx")).toContain("Post an opportunity");
    expect(read("src/pages/workspace/CollaboratePanel.tsx")).toContain("Find Talent");
    expect(read("src/pages/workspace/JobsPanel.tsx")).toContain("Post an opportunity");
    expect(read("src/pages/workspace/ServicesPanel.tsx")).toContain("setShowCreate(true)");
  });
});
