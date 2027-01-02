import { useState, useEffect, useCallback } from "react";
import { X, Zap, TrendingUp, Star, Check, Loader2 } from "lucide-react";
import { useAuthStore } from "@/store/auth";
import { useModalFocus } from "@/hooks/useModalFocus";
import { apiUrl, getStoredToken, apiFetch } from "@/lib/api";
import { useI18n, useT } from "@/lib/i18n";
import {
  FlutterwaveProblemLines,
  type FlutterwaveProblem,
} from "@/components/payments/PaymentStatusCard";

type FlwResult = { status: string; transaction_id: string; tx_ref: string };
interface FlwConfig {
  public_key: string;
  tx_ref: string;
  amount: number;
  currency: string;
  payment_options: string;
  customer: { email: string; name: string };
  customizations: { title: string; description: string; logo?: string };
  callback: (r: FlwResult) => void;
  onclose: () => void;
}

type Plan = {
  key: "starter" | "growth" | "spotlight";
  labelKey: string;
  label: string;
  price: number;
  days: number;
  icon: typeof Zap;
  color: string;
  border: string;
  features: Array<{ key: string; fallback: string; days?: boolean }>;
  popular?: boolean;
};

const PLANS: Plan[] = [
  {
    key: "starter", labelKey: "boost.starter", get label() { return useI18n.getState().t("boost.starter", "Starter Boost"); }, price: 5, days: 2,
    icon: Zap, color: "from-blue-500 to-blue-600", border: "border-blue-500/40",
    features: [
      { key: "boost.featVisibility", get fallback() { return useI18n.getState().t("boost.featVisibility", "3.5× visibility boost"); } },
      { key: "boost.featFeatured", get fallback() { return useI18n.getState().t("boost.featFeatured", "Featured in feed"); } },
      { key: "boost.featCampaign", get fallback() { return useI18n.getState().t("boost.featCampaign", "{{days}}-day campaign"); }, days: true },
    ],
  },
  {
    key: "growth", labelKey: "boost.growth", get label() { return useI18n.getState().t("boost.growth", "Growth Boost"); }, price: 15, days: 7,
    icon: TrendingUp, color: "from-purple-500 to-purple-600", border: "border-purple-500/40",
    features: [
      { key: "boost.featVisibility", get fallback() { return useI18n.getState().t("boost.featVisibility", "3.5× visibility boost"); } },
      { key: "boost.featPriorityPlacement", get fallback() { return useI18n.getState().t("boost.featPriorityPlacement", "Priority placement"); } },
      { key: "boost.featCampaign", get fallback() { return useI18n.getState().t("boost.featCampaign", "{{days}}-day campaign"); }, days: true },
      { key: "boost.featAnalytics", get fallback() { return useI18n.getState().t("boost.featAnalytics", "Analytics tracking"); } },
    ],
    popular: true,
  },
  {
    key: "spotlight", labelKey: "boost.spotlight", get label() { return useI18n.getState().t("post.spotlight", "Spotlight"); }, price: 30, days: 15,
    icon: Star, color: "from-amber-500 to-amber-600", border: "border-amber-500/40",
    features: [
      { key: "boost.featVisibility", get fallback() { return useI18n.getState().t("boost.featVisibility", "3.5× visibility boost"); } },
      { key: "boost.featPriority", get fallback() { return useI18n.getState().t("boost.featPriority", "Highest placement priority"); } },
      { key: "boost.featCampaign", get fallback() { return useI18n.getState().t("boost.featCampaign", "{{days}}-day campaign"); }, days: true },
      { key: "boost.featAnalytics", get fallback() { return useI18n.getState().t("boost.featAnalytics", "Analytics tracking"); } },
      { key: "boost.featBadge", get fallback() { return useI18n.getState().t("boost.featBadge", "Boosted badge on post"); } },
    ],
  },
];

type PlanKey = "starter" | "growth" | "spotlight";
type Step = "select" | "processing" | "success" | "error";
type Gateway = "flutterwave" | "stripe";

interface BoostModalProps {
  postId: number;
  postTitle: string;
  onClose: () => void;
  onSuccess?: () => void;
  /** Pre-select a plan when reopening from "Boost Again" */
  defaultPlan?: PlanKey;
}

function pollForFlutterwaveCheckout(resolve: () => void, reject: (err?: unknown) => void, timeout = 6000): void {
  const start = Date.now();
  const check = () => {
    if ((window as Window & { FlutterwaveCheckout?: unknown }).FlutterwaveCheckout) {
      resolve();
    } else if (Date.now() - start > timeout) {
      reject(new Error("Payment provider did not initialize in time"));
    } else {
      setTimeout(check, 80);
    }
  };
  check();
}

function loadFlutterwaveScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if ((window as Window & { FlutterwaveCheckout?: unknown }).FlutterwaveCheckout) {
      resolve();
      return;
    }
    const existing = document.getElementById("flw-checkout-script");
    if (existing) {
      pollForFlutterwaveCheckout(resolve, reject);
      return;
    }
    const s = document.createElement("script");
    s.id = "flw-checkout-script";
    s.src = "https://checkout.flutterwave.com/v3.js";
    s.onload = () => pollForFlutterwaveCheckout(resolve, reject);
    s.onerror = () => reject(new Error("Failed to load payment provider"));
    document.head.appendChild(s);
  });
}

export function BoostModal({ postId, postTitle, onClose, onSuccess, defaultPlan }: BoostModalProps) {
  const t = useT();
  const { user } = useAuthStore();
  const [selectedPlan, setSelectedPlan] = useState<PlanKey>(defaultPlan ?? "growth");
  const [step, setStep] = useState<Step>("select");
  const [errorMsg, setErrorMsg] = useState("");
  const [boostEndsAt, setBoostEndsAt] = useState<string>("");
  const [gateway, setGateway] = useState<Gateway>("flutterwave");
  // Unknown until the server answers: never offer a provider that may
  // not be configured (a dead Pay button that fails after clicking).
  const [availableGateways, setAvailableGateways] = useState<{ flutterwave: boolean; stripe: boolean } | null>(null);
  const [gatewayModes, setGatewayModes] = useState<{ flutterwave?: string; stripe?: string }>({});
  const [flwProblems, setFlwProblems] = useState<FlutterwaveProblem[]>([]);
  // A failed status check is not "not configured", keep them distinct.
  const [gatewayCheckFailed, setGatewayCheckFailed] = useState(false);
  const [boostEnabled, setBoostEnabled] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const dialogRef = useModalFocus<HTMLDivElement>(onClose);

  useEffect(() => {
    void apiFetch("/api/boost/payment-methods", { credentials: "include" })
      .then(res => res.ok ? res.json() as Promise<{ flutterwave?: boolean; stripe?: boolean; boostEnabled?: boolean; modes?: { flutterwave?: string; stripe?: string }; diagnostics?: { flutterwave?: { problems?: FlutterwaveProblem[] } } }> : null)
      .then(data => {
        if (!data) { setGatewayCheckFailed(true); return; }
        if (data.boostEnabled === false) setBoostEnabled(false);
        const configured = { flutterwave: Boolean(data.flutterwave), stripe: Boolean(data.stripe) };
        setAvailableGateways(configured);
        setGatewayModes(data.modes ?? {});
        setFlwProblems(data.diagnostics?.flutterwave?.problems ?? []);
        if (!configured.flutterwave && configured.stripe) setGateway("stripe");
      })
      .catch(() => setGatewayCheckFailed(true));
  }, []);

  useEffect(() => {
    if (gateway === "flutterwave") void loadFlutterwaveScript().catch(() => {});
  }, [gateway]);

  const verifyPayment = useCallback(async (txRef: string, transactionId: string) => {
    try {
      const token = getStoredToken();
      const res = await apiFetch(`/api/boost/verify-payment?tx_ref=${encodeURIComponent(txRef)}&transaction_id=${encodeURIComponent(transactionId)}`,
        { credentials: "include", headers: token ? { Authorization: `Bearer ${token}` } : {} }
      );
      const data = await res.json() as { ok?: boolean; boostEndsAt?: string; error?: string };
      if (data.ok) {
        setBoostEndsAt(data.boostEndsAt ?? "");
        setStep("success");
        onSuccess?.();
      } else {
        setErrorMsg(data.error ?? "Payment verification failed.");
        setStep("error");
      }
    } catch {
      setErrorMsg(t("ui.networkErrorDuringVerificationContactSupport", "Network error during verification. Contact support if charged."));
      setStep("error");
    }
  }, [onSuccess]);

  const startPayment = useCallback(async () => {
    if (!user || isSubmitting) return;
    const plan = PLANS.find(p => p.key === selectedPlan)!;
    setIsSubmitting(true);
    setStep("processing");

    try {
      const token = getStoredToken();
      if (gateway === "stripe") {
        const initRes = await apiFetch("/api/boost/stripe/init-payment", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          credentials: "include",
          body: JSON.stringify({ postId, plan: selectedPlan }),
        });
        const initData = await initRes.json() as { checkoutUrl?: string; error?: string };
        if (!initRes.ok || !initData.checkoutUrl) {
          setErrorMsg(initData.error ?? "Failed to initialise Stripe checkout.");
          setStep("error");
          return;
        }
        window.location.assign(initData.checkoutUrl);
        return;
      }

      await loadFlutterwaveScript();

      const initRes = await apiFetch("/api/boost/init-payment", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        credentials: "include",
        body: JSON.stringify({ postId, plan: selectedPlan }),
      });
      if (initRes.status === 503) {
        const body = await initRes.json().catch(() => ({})) as { error?: string };
        setErrorMsg(body.error ?? "Boost payments are not set up yet, so checkout cannot start. You have not been charged.");
        setStep("error");
        return;
      }
      const initData = await initRes.json() as {
        txRef?: string;
        amount?: number;
        currency?: string;
        publicKey?: string;
        error?: string;
      };

      if (!initData.txRef || !initData.publicKey) {
        setErrorMsg(initData.error ?? "Failed to initialise payment.");
        setStep("error");
        return;
      }

      const flwCheckout = (window as Window & { FlutterwaveCheckout?: (c: FlwConfig) => void }).FlutterwaveCheckout;
      if (!flwCheckout) {
        setErrorMsg(t("ui.paymentSDKNotLoadedPleaseRefresh", "Payment SDK not loaded. Please refresh and try again."));
        setStep("error");
        return;
      }

      flwCheckout({
        public_key: initData.publicKey,
        tx_ref: initData.txRef,
        amount: initData.amount ?? plan.price,
        currency: initData.currency ?? "USD",
        payment_options: "card",
        customer: {
          email: user.email ?? "",
          name: user.displayName ?? user.username ?? "Creator",
        },
        customizations: {
          title: t("ui.quillHiveBoost", "QuillHive Boost"),
          description: `${plan.label} for "${postTitle.slice(0, 50)}"`,
          logo: `${window.location.origin}/images/logo-icon-192.png`,
        },
        callback: (data) => {
          if (data.status === "successful") {
            setStep("processing");
            void verifyPayment(data.tx_ref, data.transaction_id);
          } else {
            setErrorMsg(t("boost.paymentIncomplete", "Payment was not completed."));
            setStep("error");
          }
        },
        onclose: () => {
          setStep(prev => prev === "processing" ? "select" : prev);
        },
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t("boost.startFailed", "Failed to start payment. Please try again."));
      setStep("error");
    } finally {
      setIsSubmitting(false);
    }
  }, [user, selectedPlan, postId, postTitle, gateway, verifyPayment, isSubmitting, t]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="boost-modal-title"
        tabIndex={-1}
        onClick={event => event.stopPropagation()}
        className="max-h-[90dvh] overflow-y-auto rounded-2xl border border-border bg-card text-card-foreground shadow-2xl w-[95vw] max-w-lg sm:w-full"
      >
        <div className="flex items-center justify-between p-5 border-b border-border">
          <div className="flex items-center gap-2">
            <div className="p-1.5 bg-amber-500/20 rounded-lg">
              <Zap className="w-4 h-4 text-amber-400" />
            </div>
            <div>
              <h2 id="boost-modal-title" className="font-bold">{t("boost.title", "Boost this post")}</h2>
              <p className="text-xs text-muted-foreground line-clamp-1">{postTitle}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label={t("boost.closeDialog", "Close boost dialog")} className="flex h-11 w-11 items-center justify-center hover:bg-muted rounded-lg transition-colors">
            <X className="w-4 h-4 text-muted-foreground" />
          </button>
        </div>

        <div className="p-5">
          {step === "select" && !boostEnabled && (
            <div className="py-6 text-center">
              <p className="font-medium">{t("boost.unavailable", "Boost is currently unavailable")}</p>
              <p className="mt-1 text-sm text-muted-foreground">{t("boost.unavailableDesc", "New boosts are paused. Any boost you already paid for keeps running normally.")}</p>
              <button type="button" onClick={onClose} className="mt-4 rounded-lg border border-border px-4 py-2 text-sm hover:bg-muted">{t("common.close", "Close")}</button>
            </div>
          )}
          {step === "select" && boostEnabled && (
            <>
              <p className="text-sm text-muted-foreground mb-4">
                {t("boost.amplify", "Amplify your post reach with a 3.5× visibility multiplier in the discovery feed.")}
              </p>
              <div className="space-y-3 mb-5">
                {PLANS.map((plan) => {
                  const Icon = plan.icon;
                  const isSelected = selectedPlan === plan.key;
                  return (
                    <button
                      type="button"
                      key={plan.key}
                      aria-pressed={isSelected}
                      onClick={() => setSelectedPlan(plan.key)}
                      className={`w-full text-start rounded-xl border p-4 transition-all relative ${
                        isSelected
                          ? `bg-gradient-to-r ${plan.color} bg-opacity-10 ${plan.border} border-2`
                          : "border-border bg-muted/40 hover:bg-muted"
                      }`}
                    >
                      {plan.popular && (
                        <span className="absolute top-2 end-2 text-[10px] bg-purple-500 text-white px-2 py-0.5 rounded-full font-semibold">
                          {t("boost.popular", "POPULAR")}
                        </span>
                      )}
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-2">
                          <div className={`p-1.5 bg-gradient-to-br ${plan.color} rounded-lg`}>
                            <Icon className="w-3.5 h-3.5 text-white" />
                          </div>
                          <span className="font-semibold text-sm">{t(plan.labelKey, plan.label)}</span>
                        </div>
                        <div className="text-end">
                          <span className="font-bold">${plan.price}</span>
                          <span className="text-muted-foreground text-xs ms-1">USD</span>
                        </div>
                      </div>
                      <div className="text-xs text-muted-foreground mb-2">{t("boost.durationDays", "{{days}} days", { days: plan.days })}</div>
                      <div className="flex flex-wrap gap-1">
                        {plan.features.map((f) => (
                          <span key={f.key} className="text-[10px] bg-muted text-muted-foreground px-2 py-0.5 rounded-full">
                            {f.days ? t(f.key, f.fallback, { days: plan.days }) : t(f.key, f.fallback)}
                          </span>
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>
              {availableGateways && (availableGateways.flutterwave || availableGateways.stripe) && (
                <div className="mb-5">
                  <p className="text-xs text-muted-foreground mb-2" id="boost-payment-method-label">{t("boost.paymentMethod", "Payment method")}</p>
                  <div className="grid grid-cols-2 gap-2">
                    {availableGateways.flutterwave && (
                      <button
                        type="button"
                        aria-pressed={gateway === "flutterwave"}
                        onClick={() => setGateway("flutterwave")}
                        className={`rounded-lg border px-3 py-2 text-sm ${gateway === "flutterwave" ? "border-amber-400 bg-amber-400/10 text-foreground" : "border-border text-muted-foreground"}`}
                      >
                        {t("boost.payFlutterwave", "Pay with Flutterwave")}
                        <span className="block text-[11px] text-muted-foreground">{t("ui.nigeriaAfricaInternational", "Nigeria/Africa & international")}</span>
                      </button>
                    )}
                    {availableGateways.stripe && (
                      <button
                        type="button"
                        aria-pressed={gateway === "stripe"}
                        onClick={() => setGateway("stripe")}
                        className={`rounded-lg border px-3 py-2 text-sm ${gateway === "stripe" ? "border-amber-400 bg-amber-400/10 text-foreground" : "border-border text-muted-foreground"}`}
                      >
                        {t("boost.payStripe", "Pay with Card (Stripe)")}
                        <span className="block text-[11px] text-muted-foreground">{t("ui.internationalCards", "International cards")}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
              {gatewayCheckFailed && (
                <p className="mb-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-center text-sm text-muted-foreground" role="status">
                  
                  {t("ui.weCouldNotCheckPaymentStatus", "We could not check payment status, the server did not answer. This does not mean payments are unconfigured. Close and try again; you have not been charged.")}
                </p>
              )}
              {availableGateways && !availableGateways.flutterwave && !availableGateways.stripe && (
                <p className="mb-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-center text-sm text-muted-foreground" role="status">
                  
                  {t("ui.noPaymentProviderIsSetUp", "No payment provider is set up yet (Flutterwave: not set up · Stripe: not set up), so Boost cannot be bought right now. You have not been charged. An admin needs to add the payment keys on the API server (Render → Environment).")}
                </p>
              )}
              {availableGateways && !availableGateways.flutterwave && flwProblems.length > 0 && (
                <div className="mb-3 rounded-lg border border-border bg-muted/40 px-3 py-2" role="status">
                  <FlutterwaveProblemLines problems={flwProblems} onlyBlocking />
                </div>
              )}
              {availableGateways && (availableGateways.flutterwave !== availableGateways.stripe) && (
                <p className="mb-3 text-center text-xs text-muted-foreground" role="status">
                  {availableGateways.flutterwave
                    ? t("ui.stripeIsNotSetUpYet", "Stripe is not set up yet; Flutterwave is ready{{v1}}.", { v1: gatewayModes.flutterwave === "test" ? " in test mode (no real money moves)" : "" })
                    : t("ui.flutterwaveIsNotSetUpYet", "Flutterwave is not set up yet; Stripe is ready{{v1}}.", { v1: gatewayModes.stripe === "test" ? " in test mode (no real money moves)" : "" })}
                </p>
              )}
              <button
                onClick={() => void startPayment()}
                disabled={isSubmitting || !availableGateways || (!availableGateways.flutterwave && !availableGateways.stripe)}
                className="w-full bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-black font-bold py-3 rounded-xl transition-all flex items-center justify-center gap-2"
              >
                {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />}
                {isSubmitting ? t("boost.starting", "Starting payment...") : t("boost.payNow", "Pay ${{price}} · Boost Now", { price: PLANS.find(p => p.key === selectedPlan)?.price ?? "" })}
              </button>
              <p className="text-center text-xs text-muted-foreground mt-3">
                {t("boost.secured", "Secured by {{provider}} · Instant activation · Pause or cancel in My Promotions", { provider: gateway === "stripe" ? "Stripe" : "Flutterwave" })}
              </p>
            </>
          )}

          {step === "processing" && (
            <div role="status" aria-live="polite" className="py-12 flex flex-col items-center gap-4">
              <Loader2 className="w-10 h-10 text-amber-400 animate-spin" />
              <p className="text-muted-foreground text-sm">{t("boost.processing", "Processing your payment…")}</p>
            </div>
          )}

          {step === "success" && (
            <div role="status" aria-live="polite" className="py-8 flex flex-col items-center gap-4 text-center">
              <div className="w-16 h-16 bg-green-500/20 rounded-full flex items-center justify-center">
                <Check className="w-8 h-8 text-green-400" />
              </div>
              <h3 className="font-bold text-lg">{t("boost.liveTitle", "Your boost is live! 🚀")}</h3>
              <p className="text-muted-foreground text-sm max-w-xs">
                {t("boost.liveDesc", "Your post is now receiving a 3.5× visibility boost. A receipt has been sent to your email.")}
              </p>
              {boostEndsAt && (
                <p className="text-xs text-muted-foreground">
                  {t("boost.endsOn", "Campaign ends: {{date}}", { date: new Date(boostEndsAt).toLocaleDateString() })}
                </p>
              )}
              <button
                onClick={onClose}
                className="mt-2 px-4 py-1.5 bg-muted hover:bg-muted/80 text-foreground rounded-lg transition-colors text-sm font-medium"
              >
                {t("common.done", "Done")}
              </button>
            </div>
          )}

          {step === "error" && (
            <div role="alert" className="py-8 flex flex-col items-center gap-4 text-center">
              <div className="w-16 h-16 bg-red-500/20 rounded-full flex items-center justify-center">
                <X className="w-8 h-8 text-red-400" />
              </div>
              <h3 className="font-bold">{t("boost.errorTitle", "Something went wrong")}</h3>
              <p className="text-muted-foreground text-sm max-w-xs">{errorMsg}</p>
              <div className="flex gap-2 mt-2">
                <button
                  onClick={() => setStep("select")}
                  className="px-4 py-2 bg-muted hover:bg-muted/80 text-foreground rounded-xl transition-colors"
                >
                  {t("boost.tryAgain", "Try Again")}
                </button>
                <button
                  onClick={onClose}
                  className="px-4 py-2 text-muted-foreground hover:text-foreground rounded-xl transition-colors"
                >
                  {t("common.cancel", "Cancel")}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
