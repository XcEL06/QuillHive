import { useCallback, useEffect, useState } from "react";
import { BackButton } from "@/components/ui/BackButton";
import { useT } from '@/lib/i18n';
import { Loader2, Megaphone, Pause, Play } from "lucide-react";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { apiRequest } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { ImageUploadField } from "@/components/media/ImageUploadField";
import { useFeature } from "@/lib/features";
import {
  FlutterwaveProblemLines,
  type FlutterwaveProblem,
} from "@/components/payments/PaymentStatusCard";

type Gateway = "flutterwave" | "stripe";
type Audience = "everyone" | "followers" | "non_followers";

interface AdCampaign {
  id: number;
  headline: string;
  body: string;
  status: string;
  budgetCents: number;
  durationDays: number;
  impressionCap: number;
  impressions: number;
  clicks: number;
  ctr?: number;
  paidAmountCents?: number | null;
  refundCreditCents?: number;
  refundStatus?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
  createdAt: string;
}

const TOPIC_OPTIONS = [
  "writing", "poetry", "fiction", "non-fiction", "art", "photography", "music",
  "film", "design", "technology", "science", "philosophy", "history", "travel",
  "food", "wellness", "business", "education", "culture", "gaming",
];

type FlwResult = { status: string; transaction_id: string; tx_ref: string };
interface FlwConfig {
  public_key: string;
  tx_ref: string;
  amount: number;
  currency: string;
  payment_options: string;
  customer: { email: string; name: string };
  customizations: { title: string; description: string };
  callback: (r: FlwResult) => void;
  onclose: () => void;
}

function loadFlutterwaveScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    const win = window as Window & { FlutterwaveCheckout?: unknown };
    if (win.FlutterwaveCheckout) return resolve();
    const existing = document.getElementById("flw-checkout-script");
    const poll = (started: number) => {
      if (win.FlutterwaveCheckout) resolve();
      else if (Date.now() - started > 6000) reject(new Error("Payment provider did not initialize in time"));
      else setTimeout(() => poll(started), 80);
    };
    if (existing) return poll(Date.now());
    const script = document.createElement("script");
    script.id = "flw-checkout-script";
    script.src = "https://checkout.flutterwave.com/v3.js";
    script.onload = () => poll(Date.now());
    script.onerror = () => reject(new Error("Failed to load payment provider"));
    document.head.appendChild(script);
  });
}

const inputClass = "w-full rounded-xl border border-input bg-background px-3 py-2 text-sm";
const labelClass = "block text-sm font-medium mb-1";

/**
 * Create Ad: pay to run a dedicated sponsored post in other users' feeds.
 * Separate from Boost (which promotes an existing post to your audience).
 */
export default function CreateAd() {
  const t = useT();
  const adsEnabled = useFeature('ads_enabled');
  const { toast } = useToast();
  const [headline, setHeadline] = useState("");
  const [body, setBody] = useState("");
  const [mediaUrl, setMediaUrl] = useState("");
  const [destinationUrl, setDestinationUrl] = useState("");
  const [callToAction, setCallToAction] = useState("Learn more");
  const [countries, setCountries] = useState("");
  const [topics, setTopics] = useState<string[]>([]);
  const [audience, setAudience] = useState<Audience>("everyone");
  const [budgetUsd, setBudgetUsd] = useState(25);
  const [durationDays, setDurationDays] = useState(7);
  const [gateway, setGateway] = useState<Gateway>("flutterwave");
  // Unknown until the server answers, never offer an unconfigured provider.
  const [gateways, setGateways] = useState({ flutterwave: false, stripe: false });
  const [gatewayModes, setGatewayModes] = useState<{ flutterwave?: string; stripe?: string }>({});
  const [flwProblems, setFlwProblems] = useState<FlutterwaveProblem[]>([]);
  const [gatewaysKnown, setGatewaysKnown] = useState(false);
  const [gatewayCheckFailed, setGatewayCheckFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [campaigns, setCampaigns] = useState<AdCampaign[]>([]);

  const loadCampaigns = useCallback(async () => {
    try {
      const res = await apiRequest("GET", "/api/ads/my");
      const data = await res.json() as { campaigns?: AdCampaign[] };
      setCampaigns(data.campaigns ?? []);
    } catch { /* My Ads is best-effort on load. */ }
  }, []);

  useEffect(() => {
    void loadCampaigns();
    void apiRequest("GET", "/api/ads/payment-methods")
      .then(async (res) => {
        if (!res.ok) throw new Error(t("ui.paymentStatus2", "payment status {{v1}}", { v1: res.status }));
        const data = await res.json() as { flutterwave?: boolean; stripe?: boolean; modes?: { flutterwave?: string; stripe?: string }; diagnostics?: { flutterwave?: { problems?: FlutterwaveProblem[] } } };
        const configured = { flutterwave: Boolean(data.flutterwave), stripe: Boolean(data.stripe) };
        setGateways(configured);
        setGatewayModes(data.modes ?? {});
        setFlwProblems(data.diagnostics?.flutterwave?.problems ?? []);
        setGatewaysKnown(true);
        if (!configured.flutterwave && configured.stripe) setGateway("stripe");
      })
      // A failed check is not "not configured".
      .catch(() => setGatewayCheckFailed(true));
  }, [loadCampaigns]);

  // Stripe return: verify the session server-side before showing success.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sessionId = params.get("stripe_session_id");
    const adId = params.get("ad_id");
    if (!sessionId || !adId) return;
    void apiRequest("GET", `/api/ads/${adId}/stripe/session/${encodeURIComponent(sessionId)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({})) as { outcome?: string; campaign?: AdCampaign };
        if (data.outcome === "refund_credited") {
          toast({ title: t("ui.paymentRecordedAsRefundCredit", "Payment recorded as refund credit"), description: t("ui.thisCampaignCouldNotRunSo", "This campaign could not run, so the payment is owed back to you as a refund credit.") });
        } else if (data.campaign?.status === "suspended") {
          toast({ title: t("ui.adPaidAndQueued", "📣 Ad paid and queued"), description: t("ui.adsAreCurrentlyPausedYourFull", "Ads are currently paused; your full campaign will start when ads resume.") });
        } else {
          toast({ title: t("ui.yourAdIsLive", "📣 Your ad is live!"), description: t("ui.paymentVerifiedAndCampaignActivated", "Payment verified and campaign activated.") });
        }
        void loadCampaigns();
      })
      .catch((error) => toast({
        title: t("ui.paymentVerificationPending", "Payment verification pending"),
        description: error instanceof Error ? error.message : "Please check My Ads shortly.",
        variant: "destructive",
      }))
      .finally(() => window.history.replaceState(null, "", "/ads"));
  }, [loadCampaigns, toast]);

  const estimatedImpressions = Number.isFinite(budgetUsd) ? Math.floor((budgetUsd / 5) * 1000) : 0;

  const payWithFlutterwave = async (campaignId: number) => {
    await loadFlutterwaveScript();
    const initRes = await apiRequest("POST", `/api/ads/${campaignId}/flutterwave/init-payment`);
    const init = await initRes.json() as {
      txRef: string; amount: number; currency: string; publicKey: string;
      customerEmail: string; customerName: string; headline: string; error?: string;
    };
    if (!initRes.ok || !init.publicKey || !init.txRef) {
      throw new Error(init.error ?? "Flutterwave checkout could not be started. You have not been charged, please try again.");
    }
    const checkout = (window as Window & { FlutterwaveCheckout?: (c: FlwConfig) => void }).FlutterwaveCheckout;
    if (!checkout) throw new Error("Payment SDK not loaded. Please refresh and try again.");
    return new Promise<AdCampaign | undefined>((resolve, reject) => {
      let paymentCallbackFired = false;
      checkout({
        public_key: init.publicKey,
        tx_ref: init.txRef,
        amount: init.amount,
        currency: init.currency,
        payment_options: "card,banktransfer,ussd",
        customer: { email: init.customerEmail, name: init.customerName },
        customizations: { title: t("ui.quillHiveAd", "QuillHive Ad"), description: init.headline },
        callback: (result) => {
          paymentCallbackFired = true;
          if (result.status !== "successful" && result.status !== "completed") {
            reject(new Error("Payment was not completed"));
            return;
          }
          apiRequest(
            "GET",
            `/api/ads/${campaignId}/flutterwave/verify?tx_ref=${encodeURIComponent(result.tx_ref)}&transaction_id=${encodeURIComponent(result.transaction_id)}`,
          ).then(async (res) => {
            const data = await res.json().catch(() => ({})) as { campaign?: AdCampaign };
            resolve(data.campaign);
          }).catch(reject);
        },
        // Flutterwave also fires onclose after a successful payment;
        // only treat it as abandonment when no callback arrived.
        onclose: () => { if (!paymentCallbackFired) reject(new Error("Payment window closed")); },
      });
    });
  };

  const payForCampaign = async (campaignId: number): Promise<"redirect" | AdCampaign | undefined> => {
    if (gateway === "stripe") {
      const initRes = await apiRequest("POST", `/api/ads/${campaignId}/stripe/init-payment`);
      const init = await initRes.json() as { checkoutUrl?: string; alreadyPaid?: boolean; campaign?: AdCampaign; error?: string };
      if (init.alreadyPaid) return init.campaign;
      if (!init.checkoutUrl) throw new Error(init.error ?? "Stripe checkout could not be created. You have not been charged, please try again.");
      window.location.assign(init.checkoutUrl);
      return "redirect";
    }
    return payWithFlutterwave(campaignId);
  };

  const announcePaid = (campaign?: AdCampaign) => {
    if (campaign?.status === "suspended") {
      toast({ title: t("ui.adPaidAndQueued", "📣 Ad paid and queued"), description: t("ui.adsAreCurrentlyPausedYourFull", "Ads are currently paused; your full campaign will start when ads resume.") });
    } else if (campaign?.status === "rejected" || campaign?.status === "expired" || campaign?.status === "completed") {
      toast({ title: t("ui.paymentRecordedAsRefundCredit", "Payment recorded as refund credit"), description: t("ui.thisCampaignCouldNotRunSo", "This campaign could not run, so the payment is owed back to you as a refund credit.") });
    } else {
      toast({ title: t("ui.yourAdIsLive", "📣 Your ad is live!"), description: t("ui.paymentVerifiedAndCampaignActivated", "Payment verified and campaign activated.") });
    }
  };

  const payPending = async (campaign: AdCampaign) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const result = await payForCampaign(campaign.id);
      if (result !== "redirect") announcePaid(result);
      await loadCampaigns();
    } catch (error) {
      toast({
        title: t("ui.couldNotCompletePayment", "Could not complete payment"),
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
      await loadCampaigns();
    } finally {
      setSubmitting(false);
    }
  };

  const submit = async () => {
    if (submitting || uploadingMedia) return;
    setSubmitting(true);
    try {
      const createRes = await apiRequest("POST", "/api/ads", {
        headline,
        body,
        mediaUrl: mediaUrl.trim() || undefined,
        destinationUrl,
        callToAction,
        budgetUsd,
        durationDays,
        targeting: {
          countries: countries.split(",").map((c) => c.trim()).filter(Boolean),
          topics,
          audience,
        },
      });
      const { campaign } = await createRes.json() as { campaign: AdCampaign };

      const result = await payForCampaign(campaign.id);
      if (result === "redirect") return;
      announcePaid(result);
      setHeadline(""); setBody(""); setMediaUrl(""); setDestinationUrl("");
      await loadCampaigns();
    } catch (error) {
      toast({
        title: t("ui.couldNotCreateAd", "Could not create ad"),
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
      await loadCampaigns();
    } finally {
      setSubmitting(false);
    }
  };

  const togglePause = async (campaign: AdCampaign) => {
    try {
      await apiRequest("PATCH", `/api/ads/${campaign.id}`, {
        action: campaign.status === "paused" ? "resume" : "pause",
      });
      await loadCampaigns();
    } catch (error) {
      toast({
        title: t("ui.couldNotUpdateAd", "Could not update ad"),
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  return (
    <AppLayout>
      <div className="mx-auto max-w-2xl py-6">
        <BackButton fallback="/promotions" />
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <Megaphone className="h-6 w-6 text-primary" /> {t('nav.createAd', 'Create Ad')}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("ui.runADedicatedSponsoredPostIn", "Run a dedicated sponsored post in other users' feeds, clearly labeled “Sponsored”. This is separate from Boost, which promotes an existing post to your own audience.")}
        </p>

        {!adsEnabled && (
          <p className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm" role="status">
            {t('createAd.disabled', 'Ads are currently paused on QuillHive. New campaigns cannot be created or paid for right now. Paid campaigns are suspended with their remaining time preserved and will resume when ads return. You can still view, pause and resume your campaigns below.')}
          </p>
        )}
        {adsEnabled && (
        <form
          className="mt-6 space-y-4 rounded-2xl border border-border/70 bg-card p-5 shadow-sm"
          onSubmit={(event) => { event.preventDefault(); void submit(); }}
        >
          <div>
            <label className={labelClass} htmlFor="ad-headline">{t("settings.headline", "Headline")}</label>
            <input id="ad-headline" className={inputClass} value={headline} maxLength={120}
              onChange={(e) => setHeadline(e.target.value)} placeholder={t("ui.myNewBookIsOut", "My new book is out")} required />
          </div>
          <div>
            <label className={labelClass} htmlFor="ad-body">{t("ui.adText", "Ad text")}</label>
            <textarea id="ad-body" className={inputClass} value={body} maxLength={500} rows={3}
              onChange={(e) => setBody(e.target.value)} placeholder={t("ui.tellPeopleWhyTheyShouldCare", "Tell people why they should care…")} required />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="ad-url">{t("ui.destinationURL", "Destination URL")}</label>
              <input id="ad-url" className={inputClass} value={destinationUrl} type="url"
                onChange={(e) => setDestinationUrl(e.target.value)} placeholder="https://…" required />
            </div>
            <div>
              <label className={labelClass} htmlFor="ad-cta">{t("ui.callToAction", "Call to action")}</label>
              <input id="ad-cta" className={inputClass} value={callToAction} maxLength={30}
                onChange={(e) => setCallToAction(e.target.value)} />
            </div>
          </div>
          <div>
            <span className={labelClass}>{t("ui.adImageOptional", "Ad image (optional)")}</span>
            <ImageUploadField
              value={mediaUrl}
              onChange={setMediaUrl}
              onUploadingChange={setUploadingMedia}
              category="ad"
              label={t("ui.uploadAdImage", "Upload ad image")}
              previewClassName="aspect-video"
            />
            <label className={`${labelClass} mt-2`} htmlFor="ad-media">{t("ui.orPasteAnImageURL", "…or paste an image URL")}</label>
            <input id="ad-media" className={inputClass} value={mediaUrl}
              onChange={(e) => setMediaUrl(e.target.value)} placeholder="https://…" />
          </div>

          <fieldset>
            <legend className={labelClass}>{t("ui.targeting", "Targeting")}</legend>
            <label className={labelClass} htmlFor="ad-countries">{t("ui.countriesCommaSeparatedCodesOrNames", "Countries (comma-separated codes or names, blank = everywhere)")}</label>
            <input id="ad-countries" className={inputClass} value={countries}
              onChange={(e) => setCountries(e.target.value)} placeholder={t("ui.nGGBUS", "NG, GB, US")} />
            <div className="mt-3 flex flex-wrap gap-1.5" aria-label={t("ui.targetTopics", "Target topics")}>
              {TOPIC_OPTIONS.map((topic) => (
                <button
                  key={topic}
                  type="button"
                  aria-pressed={topics.includes(topic)}
                  onClick={() => setTopics((current) =>
                    current.includes(topic) ? current.filter((t) => t !== topic) : [...current, topic])}
                  className={`rounded-full border px-2.5 py-1 text-xs capitalize ${
                    topics.includes(topic)
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground"
                  }`}
                >
                  {topic}
                </button>
              ))}
            </div>
            <label className={`${labelClass} mt-3`} htmlFor="ad-audience">{t("ui.audience", "Audience")}</label>
            <select id="ad-audience" className={inputClass} value={audience}
              onChange={(e) => setAudience(e.target.value as Audience)}>
              <option value="everyone">{t("ui.everyoneOnQuillHive", "Everyone on QuillHive")}</option>
              <option value="non_followers">{t("ui.peopleWhoDonTFollowMe", "People who don't follow me yet")}</option>
              <option value="followers">{t("ui.myFollowers", "My followers")}</option>
            </select>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="ad-budget">{t("ui.budgetUSD5500", "Budget (USD, $5–$500)")}</label>
              <input id="ad-budget" className={inputClass} type="number" min={5} max={500} step={1}
                value={budgetUsd} onChange={(e) => setBudgetUsd(Number(e.target.value))} required />
            </div>
            <div>
              <label className={labelClass} htmlFor="ad-duration">{t("ui.durationDays130", "Duration (days, 1–30)")}</label>
              <input id="ad-duration" className={inputClass} type="number" min={1} max={30} step={1}
                value={durationDays} onChange={(e) => setDurationDays(Number(e.target.value))} required />
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            {t("ui.estimatedReachUpTo", "Estimated reach: up to")} <strong>{estimatedImpressions.toLocaleString()}</strong> {t("ui.impressionsOver", "impressions over")} {durationDays} {t("ui.day", "day")}{durationDays === 1 ? "" : "s"} {t("ui.5Per1000Impressions", "($5 per 1,000 impressions).")}
          </p>

          <fieldset>
            <legend className={labelClass}>{t("workspace.services.payWith", "Pay with")}</legend>
            <div className="flex gap-2">
              {(["flutterwave", "stripe"] as Gateway[]).map((option) => (
                <button
                  key={option}
                  type="button"
                  disabled={!gateways[option]}
                  aria-pressed={gateway === option}
                  onClick={() => setGateway(option)}
                  className={`rounded-xl border px-4 py-2 text-sm capitalize disabled:opacity-40 ${
                    gateway === option ? "border-primary bg-primary/10 font-semibold" : "border-border"
                  }`}
                >
                  {option}{gateways[option] ? "" : t("ui.notConfigured", "(not configured)")}
                  <span className="block text-[11px] font-normal text-muted-foreground">
                    {option === "flutterwave" ? t("ui.nigeriaAfricaInternational", "Nigeria/Africa & international") : t("ui.internationalCards", "International cards")}
                  </span>
                </button>
              ))}
            </div>
          </fieldset>

          {gatewayCheckFailed ? (
            <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm" role="status">
              
              {t("ui.weCouldNotCheckPaymentStatus2", "We could not check payment status, the server did not answer. This does not mean payments are unconfigured. Refresh to try again; you have not been charged.")}
            </p>
          ) : gatewaysKnown && !gateways.flutterwave && !gateways.stripe ? (
            <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm" role="status">
              
              {t("ui.noPaymentProviderIsSetUp2", "No payment provider is set up yet (Flutterwave: not set up · Stripe: not set up), so ads cannot be paid for right now. You have not been charged. An admin needs to add the payment keys on the API server (Render → Environment).")}
            </p>
          ) : gatewaysKnown && (gatewayModes.flutterwave === "test" || gatewayModes.stripe === "test") ? (
            <p className="text-sm text-muted-foreground" role="status">
              
              {t("ui.testModeIsOnForAt", "Test mode is on for at least one provider: test purchases use test cards and move no real money.")}
            </p>
          ) : null}
          {gatewaysKnown && !gateways.flutterwave && flwProblems.length > 0 && (
            <div className="rounded-xl border border-border bg-muted/40 px-4 py-3" role="status">
              <FlutterwaveProblemLines problems={flwProblems} onlyBlocking />
            </div>
          )}
          <Button type="submit" disabled={!adsEnabled || submitting || uploadingMedia || (!gateways.flutterwave && !gateways.stripe)} className="w-full gap-2 rounded-xl">
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("ui.pay", "Pay $")}{budgetUsd} {t("ui.andRunAd", "and run ad")}
          </Button>
        </form>
        )}

        <section className="mt-8" aria-label={t("ui.myAds", "My ads")}>
          <h2 className="text-lg font-semibold">{t('createAd.myAds', 'My Ads')}</h2>
          {campaigns.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">{t("ui.noAdCampaignsYet", "No ad campaigns yet.")}</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {campaigns.map((campaign) => (
                <li key={campaign.id} className="rounded-xl border border-border/70 bg-card p-4 shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{campaign.headline}</p>
                      <p className="text-xs text-muted-foreground">
                        ${(campaign.budgetCents / 100).toFixed(2)} · {campaign.durationDays} {t("ui.days", "days ·")}{" "}
                        {campaign.impressions.toLocaleString()}/{campaign.impressionCap.toLocaleString()} {t("ui.impressions", "impressions ·")}{" "}
                        {campaign.clicks.toLocaleString()} {t("ui.clicks", "clicks")}
                        {campaign.impressions > 0 ? t("ui.cTR", "· {{v1}}% CTR", { v1: (((campaign.ctr ?? campaign.clicks / campaign.impressions)) * 100).toFixed(1) }) : ""}
                        {campaign.endsAt && campaign.status !== "suspended" ? t("ui.ends", "· ends {{v1}}", { v1: new Date(campaign.endsAt).toLocaleDateString() }) : ""}
                      </p>
                      {(campaign.refundCreditCents ?? 0) > 0 && (
                        <p className="text-xs text-amber-600 dark:text-amber-400">
                          {t("ui.refundCredit", "Refund credit $")}{(campaign.refundCreditCents! / 100).toFixed(2)}
                          {campaign.refundStatus === "refunded" ? t("ui.paid", "(paid)") : t("ui.owedContactSupportToClaim", "owed, contact support to claim")}
                        </p>
                      )}
                    </div>
                    <Badge variant={campaign.status === "active" ? "default" : "secondary"} className="capitalize">
                      {campaign.status === "suspended" ? t("ui.suspendedAdsPaused", "Suspended, ads paused") : campaign.status.replace("_", " ")}
                    </Badge>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {campaign.status === "pending_payment" && (
                      <Button type="button" size="sm" className="gap-1.5" disabled={!adsEnabled || submitting}
                        onClick={() => void payPending(campaign)}>
                        {t("ui.pay", "Pay $")}{(campaign.budgetCents / 100).toFixed(2)} {t("ui.with", "with")} {gateway}
                      </Button>
                    )}
                    {(campaign.status === "active" || campaign.status === "paused" || campaign.status === "suspended") && (
                      <Button type="button" variant="outline" size="sm" className="gap-1.5"
                        onClick={() => void togglePause(campaign)}>
                        {campaign.status === "paused"
                          ? <><Play className="h-3.5 w-3.5" /> {t("ui.resume", "Resume")}</>
                          : <><Pause className="h-3.5 w-3.5" /> {t("ui.pause", "Pause")}</>}
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </AppLayout>
  );
}
