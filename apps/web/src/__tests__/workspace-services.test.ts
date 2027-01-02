import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "ja", "ko", "pt", "zh"];

function workspaceKeys(locale: string): { tab: unknown; services: Record<string, string> } {
  const bundle = JSON.parse(
    readFileSync(join(process.cwd(), "public/locales", `${locale}.json`), "utf8"),
  ) as { workspace?: { tabServices?: unknown; services?: Record<string, string> } };
  return { tab: bundle.workspace?.tabServices, services: bundle.workspace?.services ?? {} };
}

describe("Workspace Services i18n", () => {
  it("every locale has the Services tab and the full services key set", () => {
    const english = workspaceKeys("en");
    const englishKeys = Object.keys(english.services).sort();
    expect(englishKeys.length).toBeGreaterThan(40);
    for (const locale of LOCALES) {
      const { tab, services } = workspaceKeys(locale);
      expect(tab, `${locale} tabServices`).toBeTruthy();
      expect(Object.keys(services).sort(), `${locale} services keys`).toEqual(englishKeys);
      for (const value of Object.values(services)) expect(value.trim().length).toBeGreaterThan(0);
    }
  });

  it("payment copy never claims the creator was credited before release", () => {
    const paymentComplete = readFileSync(
      join(process.cwd(), "src/pages/payments/PaymentComplete.tsx"),
      "utf8",
    );
    expect(paymentComplete).not.toMatch(/has been credited/i);
    expect(paymentComplete).toMatch(/pending in QuillHive's ledger \(not third-party escrow\)/i);
    expect(paymentComplete).not.toMatch(/held pending/i);

    const servicesPanel = readFileSync(
      join(process.cwd(), "src/pages/workspace/ServicesPanel.tsx"),
      "utf8",
    );
    expect(servicesPanel).toMatch(/no automatic payout/i);
    expect(servicesPanel).not.toMatch(/credited/i);
  });

  it("earnings-off copy says QuillHive holds no Workspace earnings", () => {
    const workspace = readFileSync(join(process.cwd(), "src/pages/workspace/Workspace.tsx"), "utf8");
    expect(workspace).toContain("creatorIncomeEnabled");
    expect(workspace).toContain("safetyBodyEarningsOff");
    expect(workspace).toContain("QuillHive does not hold Workspace earnings right now");
    expect(workspace).toContain("arrange any payment directly with the other party");
    const draft = readFileSync(join(process.cwd(), "src/components/collaboration/SmartProjectDraft.tsx"), "utf8");
    expect(draft).toContain("thisDraftRecordsMilestonesEarningsOff");
    expect(draft).toContain("paid service checkout is switched off");
    for (const locale of LOCALES) {
      const bundle = JSON.parse(readFileSync(join(process.cwd(), "public/locales", `${locale}.json`), "utf8"));
      expect(bundle.workspace.safetyBodyEarningsOff, locale).toBeTruthy();
      expect(bundle.ui.thisDraftRecordsMilestonesEarningsOff, locale).toBeTruthy();
    }
  });

  it("Collaborate panel accepts the API's bare-array response", () => {
    const panel = readFileSync(
      join(process.cwd(), "src/pages/workspace/CollaboratePanel.tsx"),
      "utf8",
    );
    expect(panel).toMatch(/Array\.isArray\(cr\)/);
    expect(panel).toMatch(/res\.ok/);
  });

  it("Smart Project Draft has no simulated escrow and persists via API", () => {
    const draft = readFileSync(
      join(process.cwd(), "src/components/collaboration/SmartProjectDraft.tsx"),
      "utf8",
    );
    expect(draft).not.toMatch(/simulated escrow/i);
    expect(draft).not.toMatch(/escrowConfirmed/);
    expect(draft).toMatch(/\/api\/collaboration\/project-drafts/);
  });
});

describe("Workspace Part B surfaces", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

  it("applications inbox covers owner review and applicant tracking", () => {
    const panel = read("src/pages/workspace/ApplicationsPanel.tsx");
    expect(panel).toContain('role, page: String(page)');
    expect(panel).toContain('act(application, "accepted")');
    expect(panel).toContain('act(application, "rejected")');
    expect(panel).toContain("Withdraw");
    expect(panel).toContain("Confirm complete");
    expect(panel).toContain("Re-apply");
    expect(read("src/pages/workspace/Workspace.tsx")).toContain("ApplicationsPanel");
  });

  it("share links preserve the opportunity id and land on its detail page", () => {
    expect(read("src/components/opportunities/OpportunityShareDialog.tsx")).toContain("/opportunities/${opportunityId}");
    expect(read("src/App.tsx")).toContain('path="/opportunities/:id"');
    expect(read("src/App.tsx")).toContain("OpportunityDetail");
  });

  it("apply requires confirmation and rejected/withdrawn can re-apply", () => {
    const actions = read("src/components/opportunities/ApplyOpportunityActions.tsx");
    expect(actions).toContain("Confirm application");
    expect(actions).toContain('status === "rejected" || status === "cancelled"');
    expect(actions).toContain("role=applicant&jobId=");
  });

  it("jobs panel debounces search, resets page on type filter, honest empty states", () => {
    const panel = read("src/pages/workspace/JobsPanel.tsx");
    expect(panel).toContain("debouncedSearch");
    expect(panel).toContain("setTypeFilter(v as JobType); setPage(1);");
    expect(panel).toContain("No opportunities match your filters.");
    expect(panel).toContain("scope: showMine ? 'mine' : undefined");
  });

  it("post dialog has category/fee/expiry and an honest review toast", () => {
    const dialog = read("src/pages/workspace/PostJobDialog.tsx");
    expect(dialog).toContain("job-category");
    expect(dialog).toContain("job-fee-details");
    expect(dialog).toContain("job-expires");
    expect(dialog).toContain("Submitted for review");
    expect(dialog).toContain("not visible to others yet");
  });

  it("services panel edits/deletes, paginates and links to Talent for availability", () => {
    const panel = read("src/pages/workspace/ServicesPanel.tsx");
    expect(panel).toContain("startEdit");
    expect(panel).toContain("deleteListing");
    expect(panel).not.toContain("/api/users/me/availability");
    expect(panel).toContain('href="/workspace?tab=talent"');
    expect(panel).toContain("data?.total");
  });

  it("skills/endorsements are not earnings-gated on the profile", () => {
    const profile = read("src/pages/profile/Profile.tsx");
    expect(profile).not.toContain("creatorIncomeEnabled && creatorProfile.skills");
    expect(profile).toContain("alreadyEndorsed");
    expect(profile).toContain("skill.toLowerCase()");
  });
});
