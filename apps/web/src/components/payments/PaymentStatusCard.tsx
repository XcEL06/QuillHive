import { CreditCard } from "lucide-react";
import { useT } from "@/lib/i18n";

export type PaymentMode = "test" | "live" | "unknown" | "unconfigured";

export interface FlutterwaveProblem {
  code: string;
  severity: "blocking" | "warning";
  env: string[];
  message: string;
  params?: Record<string, string>;
}

export interface PaymentDiagnostics {
  flutterwave?: {
    problems?: FlutterwaveProblem[];
    missingEnv?: string[];
    sources?: Record<string, string | null>;
    shadowedEnv?: string[];
  };
}

export interface PaymentStatus {
  flutterwave: boolean;
  stripe: boolean;
  modes?: { flutterwave?: PaymentMode; stripe?: PaymentMode };
  anyConfigured?: boolean;
  diagnostics?: PaymentDiagnostics;
}

function providerLine(name: string, ready: boolean, mode?: PaymentMode): string {
  if (!ready) return `${name}: not set up`;
  if (mode === "test") return `${name}: ready (test mode, no real money moves)`;
  if (mode === "live") return `${name}: ready (live)`;
  return `${name}: ready`;
}

/**
 * Translated template per API problem code. The API message is the
 * English fallback, so a new code still renders exact guidance before
 * its translation lands. Templates only ever interpolate env NAMES,
 * modes and lengths, never values.
 */
const PROBLEM_TEMPLATES: Record<string, { key: string; fallback: string }> = {
  public_key_missing: { key: "payment.problemPublicKeyMissing", fallback: "Flutterwave public key is missing. Set FLW_PUBLIC_KEY on the API service (alias FLUTTERWAVE_PUBLIC_KEY also works) to the Public Key from Flutterwave dashboard Settings, API Keys." },
  public_key_swapped: { key: "payment.problemPublicKeySwapped", fallback: "{{envName}} contains a secret key (it starts FLWSECK). The public and secret keys look swapped: FLW_PUBLIC_KEY must hold the Public Key starting FLWPUBK." },
  public_key_format: { key: "payment.problemPublicKeyFormat", fallback: "{{envName}} is set but does not look like a Flutterwave public key (expected FLWPUBK_TEST-... for test or FLWPUBK-... for live, no quotes or spaces). Copy the Public Key again from Flutterwave dashboard Settings, API Keys." },
  secret_key_missing: { key: "payment.problemSecretKeyMissing", fallback: "Flutterwave secret key is missing. Set FLW_SECRET_KEY on the API service (alias FLUTTERWAVE_SECRET_KEY also works) to the Secret Key from Flutterwave dashboard Settings, API Keys. Never put it on the web service." },
  secret_key_swapped: { key: "payment.problemSecretKeySwapped", fallback: "{{envName}} contains a public key (it starts FLWPUBK). The public and secret keys look swapped: FLW_SECRET_KEY must hold the Secret Key starting FLWSECK." },
  secret_key_format: { key: "payment.problemSecretKeyFormat", fallback: "{{envName}} is set but does not look like a Flutterwave secret key (expected FLWSECK_TEST-... for test or FLWSECK-... for live, no quotes or spaces). Copy the Secret Key again from Flutterwave dashboard Settings, API Keys." },
  key_mode_mismatch: { key: "payment.problemKeyModeMismatch", fallback: "Flutterwave public key is {{publicMode}} mode but the secret key is {{secretMode}} mode. Checkout will be rejected by Flutterwave. Copy both keys from the same mode in the dashboard (test keys contain _TEST, live keys do not)." },
  webhook_secret_missing: { key: "payment.problemWebhookSecretMissing", fallback: "Flutterwave webhook secret hash is missing, so checkout is disabled even though the API keys are set. It is not one of the dashboard API keys: in Flutterwave dashboard Settings, Webhooks, set the URL to the API origin plus /api/payments/webhook, invent a long random secret hash there, then set that same value as FLW_WEBHOOK_SECRET on the API service." },
  webhook_secret_looks_like_key: { key: "payment.problemWebhookSecretLooksLikeKey", fallback: "{{envName}} looks like a Flutterwave API key, not a webhook secret hash. It must equal the secret hash typed into Flutterwave dashboard Settings, Webhooks, or every webhook delivery will be rejected." },
  webhook_secret_too_short: { key: "payment.problemWebhookSecretTooShort", fallback: "{{envName}} is very short. Use a long random secret hash, and put the identical value in Flutterwave dashboard Settings, Webhooks." },
  webhook_secret_quoted: { key: "payment.problemWebhookSecretQuoted", fallback: "{{envName}} appears to be wrapped in quotes. Remove the quotes unless the dashboard secret hash itself contains them, the two values must match exactly." },
  encryption_key_missing: { key: "payment.problemEncryptionKeyMissing", fallback: "Flutterwave encryption key is missing. Boost and Ad checkout do not need it, but Workspace service checkout does. Set FLW_ENCRYPTION_KEY on the API service (alias FLUTTERWAVE_ENCRYPTION_KEY also works) to the Encryption Key from Flutterwave dashboard Settings, API Keys." },
  encryption_key_looks_like_key: { key: "payment.problemEncryptionKeyLooksLikeKey", fallback: "{{envName}} looks like a public or secret key, not the encryption key. Copy the separate Encryption Key from Flutterwave dashboard Settings, API Keys." },
  encryption_key_length: { key: "payment.problemEncryptionKeyLength", fallback: "{{envName}} is set but its length is unusual (Flutterwave encryption keys are usually 24 characters, this one is {{length}}). Check it was copied in full with no quotes or spaces. Boost and Ad checkout do not use it, Workspace service checkout does." },
  alias_shadowed: { key: "payment.problemAliasShadowed", fallback: "These Flutterwave variables are also set but ignored because another name takes precedence: {{envNames}}. Precedence is FLW_PUBLIC_KEY over FLUTTERWAVE_PUBLIC_KEY, FLW_SECRET_KEY over FLUTTERWAVE_SECRET_KEY, FLW_ENCRYPTION_KEY over FLUTTERWAVE_ENCRYPTION_KEY, and FLW_WEBHOOK_SECRET over the other webhook names. Delete the stale ones if you meant the new values to apply." },
  app_url_alias_mismatch: { key: "payment.problemAppUrlAliasMismatch", fallback: "{{envNames}} point at a different origin than APP_URL. Set them to the same value as APP_URL or delete them, payment return links read these names in different orders." },
  url_missing: { key: "payment.problemUrlMissing", fallback: "{{envName}} is not set on the API service. Set it to the real public origin so payment return and webhook URLs are correct." },
  url_invalid: { key: "payment.problemUrlInvalid", fallback: "{{envName}} is set but is not a valid URL. Set it to the full public origin, for example https://quillhive.pages.dev with no path." },
  url_has_credentials: { key: "payment.problemUrlHasCredentials", fallback: "{{envName}} contains a username or password. Remove them, it must be a plain public origin." },
  url_not_https: { key: "payment.problemUrlNotHttps", fallback: "{{envName}} is not https in production. Payment return and webhook URLs must use the https public origin." },
  url_localhost: { key: "payment.problemUrlLocalhost", fallback: "{{envName}} points at localhost in production, so payment return links would send buyers to their own device. Set it to the real public origin." },
  url_has_path: { key: "payment.problemUrlHasPath", fallback: "{{envName}} includes a path or query. Set it to the origin only, with no path." },
};

export function flutterwaveProblemText(
  t: ReturnType<typeof useT>,
  problem: FlutterwaveProblem,
): string {
  // app_url_* and api_url_* share the generic url_* templates.
  const code = problem.code.replace(/^(app|api)_url_/, "url_");
  const template = PROBLEM_TEMPLATES[code] ?? PROBLEM_TEMPLATES[problem.code];
  if (!template) return problem.message;
  return t(template.key, template.fallback, {
    envName: problem.params?.envName ?? problem.env[0] ?? "",
    envNames: problem.params?.envNames ?? problem.env.join(", "),
    publicMode: problem.params?.publicMode ?? "",
    secretMode: problem.params?.secretMode ?? "",
    length: problem.params?.length ?? "",
  });
}

/** Exact Flutterwave problems, blocking first. Shared by Promotions,
 * Boost and Create Ad so every surface gives the same diagnosis. */
export function FlutterwaveProblemLines({
  problems,
  onlyBlocking = false,
}: {
  problems?: FlutterwaveProblem[];
  onlyBlocking?: boolean;
}) {
  const t = useT();
  const list = (problems ?? []).filter(
    (p) => !onlyBlocking || p.severity === "blocking",
  );
  if (list.length === 0) return null;
  return (
    <ul className="mt-2 space-y-1.5 text-sm">
      {list.map((problem) => (
        <li
          key={problem.code}
          className={
            problem.severity === "blocking"
              ? "text-destructive"
              : "text-amber-600 dark:text-amber-400"
          }
        >
          {flutterwaveProblemText(t, problem)}
        </li>
      ))}
    </ul>
  );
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
  const problems = status?.diagnostics?.flutterwave?.problems ?? [];
  const missingEnv = status?.diagnostics?.flutterwave?.missingEnv ?? [];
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
          {!status.flutterwave && problems.length > 0 && (
            <div role="status">
              <p className="mt-3 text-sm font-medium text-foreground">
                {t("payment.flutterwaveProblemsTitle", "Why Flutterwave checkout cannot start:")}
              </p>
              <FlutterwaveProblemLines problems={problems} />
              {isAdmin && missingEnv.length > 0 && (
                <p className="mt-2 text-sm text-muted-foreground">
                  {t("payment.missingEnvNames", "Missing environment variables on the API service:")}{" "}
                  {missingEnv.map((name) => (
                    <code key={name} className="me-1.5 rounded bg-background px-1.5 py-0.5 font-mono text-[11px] text-foreground">{name}</code>
                  ))}
                </p>
              )}
            </div>
          )}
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
