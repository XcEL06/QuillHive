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
    expect(paymentComplete).toMatch(/held pending/i);

    const servicesPanel = readFileSync(
      join(process.cwd(), "src/pages/workspace/ServicesPanel.tsx"),
      "utf8",
    );
    expect(servicesPanel).toMatch(/no automatic payout/i);
    expect(servicesPanel).not.toMatch(/credited/i);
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
