import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

/**
 * Slice B funds: creator earnings are off and QuillHive does not hold
 * Workspace funds. Earnings UI (owed/paid/balance/withdrawal/pending)
 * must not be presented as a live feature while creator_income_enabled
 * is off, but records already owed stay readable and settleable by the
 * user and by Admin, and return in full when the flag is turned on.
 * Boost/Ad money is platform revenue, labelled separate throughout.
 */
describe("funds UI while creator_income is off", () => {
  it("Settings billing drops earnings copy and payout chrome, keeps owed records", () => {
    const settings = read("src/pages/settings/Settings.tsx");
    // Nav/search copy follows the toggle.
    expect(settings).toContain(
      'creatorIncomeEnabled ? t("settings.boostsEarningsAndCreatorPayouts"',
    );
    expect(settings).toContain('t("settings.boostsAndPaymentHistory", "Boosts and payment history")');
    expect(settings).toContain(
      "keywords: creatorIncomeEnabled ? 'payments payout withdraw earnings balance boosts billing money' : 'payments boosts billing money'",
    );
    // No "checking payout balance" chrome while off; the balance fetch
    // itself stays so pre-existing owed records still surface.
    expect(settings).toContain("{payoutLoading && creatorIncomeEnabled ? (");
    expect(settings).toContain("/api/payments/earnings/balance");
    // Payout section only renders with a real balance or requests, the
    // withdrawal form only while earnings are on, and off-state copy is
    // settlement-only, never "earnings sit in your balance".
    expect(settings).toContain("withdrawRequests.length > 0");
    expect(settings).toContain("earningsEnabled && balances.some");
    expect(settings).toContain("settings.creatorEarningsOffSettlementOnly");
    expect(settings).toContain("QuillHive does not hold new Workspace earnings");
    expect(settings).not.toContain("existing balance and requests remain visible here");
  });

  it("Admin dashboard hides the withdrawals queue unless on or owed, labels platform revenue", () => {
    const dash = read("src/pages/admin/components/AdminDashboard.tsx");
    expect(dash).toContain('useFeature("creator_income_enabled")');
    expect(dash).toContain(
      "const showWithdrawalsQueue = creatorIncomeEnabled || (data?.queues.withdrawalsPending ?? 0) > 0;",
    );
    expect(dash).toContain("...(showWithdrawalsQueue ?");
    expect(dash).toContain('"Platform revenue (Boost+Ads)"');
    expect(dash).toContain("not user earnings");
    // Refund owed on this dashboard is Boost+Ads only, and says so.
    expect(dash).toContain('"Boost/Ad refund owed"');
    expect(dash).not.toContain('"Refund owed"');
  });

  it("Admin revenue hides earnings queues unless on or owed, Boost/Ads stay platform revenue", () => {
    const revenue = read("src/pages/admin/components/AdminRevenue.tsx");
    expect(revenue).toContain('useFeature("creator_income_enabled")');
    expect(revenue).toContain(
      "const showWithdrawals = creatorIncomeEnabled || withdrawals.length > 0 || Boolean(withdrawalsError);",
    );
    expect(revenue).toContain(
      "const showServiceRefunds = creatorIncomeEnabled || serviceRefunds.length > 0 || Boolean(serviceRefundsError);",
    );
    expect(revenue).toContain("{showWithdrawals && <section");
    expect(revenue).toContain("{showServiceRefunds && <section");
    expect(revenue).toContain("...(showServiceRefunds ? [{ label:");
    // Admin API access to the records is preserved either way.
    expect(revenue).toContain("/api/payments/earnings/withdrawals/admin");
    expect(revenue).toContain("/api/payments/earnings/refunds/admin");
    expect(revenue).toContain("Platform revenue, gross paid, all boosts, not user earnings");
    expect(revenue).toContain("Ad platform revenue (paid campaigns)");
    expect(revenue).toContain("Platform revenue, separate from creator earnings.");
    expect(revenue).toContain(
      "Creator earnings are off: this queue only settles records from before the switch-off.",
    );
    const shell = read("src/pages/admin/components/AdminConsoleShell.tsx");
    expect(shell).toContain("Boost and ad platform revenue and refunds");
    expect(shell).not.toContain("refunds and payouts, money in and money owed");
  });

  it("Terms, Workspace and Creator Dashboard keep earnings off and revenue separate", () => {
    const terms = read("src/pages/legal/Terms.tsx");
    expect(terms).toContain("QuillHive does not hold Workspace earnings");
    expect(terms).toContain("legal.boostAndAdPaymentsArePlatformRevenue");
    expect(terms).toContain("paying for promotion does not create a creator balance");
    expect(terms).toContain("amounts already owed can still be settled");

    const workspace = read("src/pages/workspace/Workspace.tsx");
    expect(workspace).toContain('creatorIncomeEnabled || section.value !== "services"');
    expect(workspace).toContain("{creatorIncomeEnabled && <TabsContent value=\"services\">");
    expect(workspace).toContain("QuillHive does not hold Workspace earnings right now");

    const dash = read("src/pages/dashboard/CreatorDashboard.tsx");
    expect(dash).toContain("{creatorIncomeEnabled && <Card");
    expect(dash).toContain(
      'creatorIncomeEnabled ? apiFetch("/api/income?limit=5"',
    );
  });

  it("new funds copy exists in every locale", () => {
    for (const lang of ["en", "ar", "de", "es", "fr", "hi", "ja", "ko", "pt", "zh"]) {
      const bundle = JSON.parse(read(`public/locales/${lang}.json`));
      expect(bundle.settings.boostsAndPaymentHistory, lang).toBeTruthy();
      expect(bundle.settings.creatorEarningsOffSettlementOnly, lang).toBeTruthy();
      expect(bundle.legal.boostAndAdPaymentsArePlatformRevenue, lang).toBeTruthy();
    }
  });
});
