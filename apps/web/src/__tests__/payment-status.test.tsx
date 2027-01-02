import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PaymentStatusCard } from "@/components/payments/PaymentStatusCard";

describe("PaymentStatusCard (Promotions)", () => {
  it("explains clearly when no provider is configured", () => {
    const html = renderToStaticMarkup(
      <PaymentStatusCard
        status={{ flutterwave: false, stripe: false, modes: { flutterwave: "unconfigured", stripe: "unconfigured" } }}
        isAdmin
      />,
    );
    expect(html).toContain("Flutterwave: not set up");
    expect(html).toContain("Stripe (card): not set up");
    expect(html).toContain("No payment provider is set up on the API server yet");
    expect(html).toContain("You have not been charged");
    expect(html).toContain("Admin → Monitoring → Payments");
    expect(html).toContain("Render API service → Environment");
  });

  it("shows per-provider readiness and test mode", () => {
    const html = renderToStaticMarkup(
      <PaymentStatusCard
        status={{ flutterwave: true, stripe: false, modes: { flutterwave: "test", stripe: "unconfigured" } }}
      />,
    );
    expect(html).toContain("Flutterwave: ready (test mode, no real money moves)");
    expect(html).toContain("Stripe (card): not set up");
    expect(html).not.toContain("No payment provider is set up");
  });

  it("names the exact Flutterwave problem and missing env for admin", () => {
    const html = renderToStaticMarkup(
      <PaymentStatusCard
        status={{
          flutterwave: false,
          stripe: false,
          modes: { flutterwave: "live", stripe: "unconfigured" },
          diagnostics: {
            flutterwave: {
              missingEnv: ["FLW_WEBHOOK_SECRET"],
              problems: [{
                code: "webhook_secret_missing",
                severity: "blocking",
                env: ["FLW_WEBHOOK_SECRET"],
                message: "Flutterwave webhook secret hash is missing",
              }],
            },
          },
        }}
        isAdmin
      />,
    );
    expect(html).toContain("Why Flutterwave checkout cannot start");
    expect(html).toContain("webhook secret hash is missing");
    expect(html).toContain("FLW_WEBHOOK_SECRET");
    expect(html).toContain("Missing environment variables on the API service");
  });

  it("a failed status check is not reported as not configured", () => {
    const html = renderToStaticMarkup(<PaymentStatusCard status={null} loadFailed />);
    expect(html).toContain("could not check payment status");
    expect(html).toContain("does not mean payments are unconfigured");
    expect(html).not.toContain("not set up");
  });
});
