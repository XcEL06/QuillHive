import { CreditCard } from "lucide-react";
import { useT } from "@/lib/i18n";

export type PaymentMode = "test" | "live" | "unknown" | "unconfigured";

export interface PaymentStatus {
  flutterwave: boolean;
  stripe: boolean;
  modes?: { flutterwave?: PaymentMode; stripe?: PaymentMode };
  anyConfigured?: boolean;
}

function providerLine(name: string, ready: boolean, mode?: PaymentMode): string {
  if (!ready) return `${name}: not set up`;
  if (mode === "test") return `${name}: ready (test mode, no real money moves)`;
  if (mode === "live") return `${name}: ready (live)`;
  return `${name}: ready`;
}

/**
 * Clear payment status for Promotions: which providers can actually take
 * a payment right now, and, when none can, why purchases are disabled.
 * `status === null` means the check has not finished; `loadFailed` means
 * the API could not be reached, which must never be reported as
 * "not configured" (that sent the owner hunting for keys that may exist).
 */
export function PaymentStatusCard({
  status,
  loadFailed,
  isAdmin,
}: {
  status: PaymentStatus | null;
  loadFailed?: boolean;
  isAdmin?: boolean;
}) {
  const t = useT();
  const anyReady = Boolean(status?.flutterwave || status?.stripe);
  return (
    <section
      aria-label={t("ui.paymentStatus", "Payment status")}
      className="mb-8 rounded-2xl border border-border bg-muted/40 p-5"
    >
      <h2 className="flex items-center gap-2 font-semibold text-foreground">
        <CreditCard className="h-4 w-4 text-amber-400" />
        
        {t("ui.paymentStatus", "Payment status")}
      </h2>
      {loadFailed ? (
        <p className="mt-2 text-sm text-muted-foreground" role="status">
          
          {t("ui.weCouldNotCheckPaymentStatus3", "We could not check payment status right now, the server did not answer. This does not mean payments are unconfigured; refresh to try again. You will not be charged while checkout cannot start.")}
        </p>
      ) : !status ? (
        <p className="mt-2 text-sm text-muted-foreground" role="status">
          
          {t("ui.checkingWhichPaymentProvidersAreSet", "Checking which payment providers are set up…")}
        </p>
      ) : (
        <>
          <ul className="mt-3 space-y-1.5 text-sm">
            <li className={status.flutterwave ? "text-foreground" : "text-muted-foreground"}>
              {status.flutterwave ? "✓ " : ", "}
              {providerLine("Flutterwave", status.flutterwave, status.modes?.flutterwave)}
            </li>
            <li className={status.stripe ? "text-foreground" : "text-muted-foreground"}>
              {status.stripe ? "✓ " : ", "}
              {providerLine("Stripe (card)", status.stripe, status.modes?.stripe)}
            </li>
          </ul>
          {!anyReady && (
            <p className="mt-3 text-sm text-muted-foreground" role="status">
              
              {t("ui.noPaymentProviderIsSetUp3", "No payment provider is set up on the API server yet, so Boost and Ad purchases are disabled and checkout cannot start. You have not been charged.")}{" "}
              {isAdmin
                ? t("ui.asAdminOpenAdminMonitoringPayments", "As admin, open Admin → Monitoring → Payments for the exact environment variable names still missing and where to add them (Render API service → Environment).")
                : t("ui.anAdminNeedsToAddThe", "An admin needs to add the payment keys on the API server before purchases open.")}
            </p>
          )}
          {anyReady && (status.modes?.flutterwave === "test" || status.modes?.stripe === "test") && (
            <p className="mt-3 text-sm text-muted-foreground">
              
              {t("ui.testModeIsOnForAt", "Test mode is on for at least one provider: test purchases use test cards and move no real money.")}
            </p>
          )}
        </>
      )}
    </section>
  );
}
