import { useCallback, useEffect, useState } from "react";
import { useT } from '@/lib/i18n';
import { Loader2, Megaphone, Pause, Play } from "lucide-react";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { apiRequest } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { ImageUploadField } from "@/components/media/ImageUploadField";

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
  const [gateways, setGateways] = useState({ flutterwave: true, stripe: false });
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
        const data = await res.json() as { flutterwave?: boolean; stripe?: boolean };
        const configured = { flutterwave: Boolean(data.flutterwave), stripe: Boolean(data.stripe) };
        setGateways(configured);
        if (!configured.flutterwave && configured.stripe) setGateway("stripe");
      })
      .catch(() => {});
  }, [loadCampaigns]);

  // Stripe return: verify the session server-side before showing success.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sessionId = params.get("stripe_session_id");
    const adId = params.get("ad_id");
    if (!sessionId || !adId) return;
    void apiRequest("GET", `/api/ads/${adId}/stripe/session/${encodeURIComponent(sessionId)}`)
      .then(() => {
        toast({ title: "📣 Your ad is live!", description: "Payment verified and campaign activated." });
        void loadCampaigns();
      })
      .catch((error) => toast({
        title: "Payment verification pending",
        description: error instanceof Error ? error.message : "Please check My Ads shortly.",
        variant: "destructive",
      }))
      .finally(() => window.history.replaceState(null, "", "/ads"));
  }, [loadCampaigns, toast]);

  const estimatedImpressions = Math.floor((budgetUsd / 5) * 1000);

  const payWithFlutterwave = async (campaignId: number) => {
    await loadFlutterwaveScript();
    const initRes = await apiRequest("POST", `/api/ads/${campaignId}/flutterwave/init-payment`);
    const init = await initRes.json() as {
      txRef: string; amount: number; currency: string; publicKey: string;
      customerEmail: string; customerName: string; headline: string;
    };
    const checkout = (window as Window & { FlutterwaveCheckout?: (c: FlwConfig) => void }).FlutterwaveCheckout;
    if (!checkout) throw new Error("Payment SDK not loaded. Please refresh and try again.");
    await new Promise<void>((resolve, reject) => {
      checkout({
        public_key: init.publicKey,
        tx_ref: init.txRef,
        amount: init.amount,
        currency: init.currency,
        payment_options: "card,banktransfer,ussd",
        customer: { email: init.customerEmail, name: init.customerName },
        customizations: { title: "QuillHive Ad", description: init.headline },
        callback: (result) => {
          if (result.status !== "successful" && result.status !== "completed") {
            reject(new Error("Payment was not completed"));
            return;
          }
          apiRequest(
            "GET",
            `/api/ads/${campaignId}/flutterwave/verify?tx_ref=${encodeURIComponent(result.tx_ref)}&transaction_id=${encodeURIComponent(result.transaction_id)}`,
          ).then(() => resolve()).catch(reject);
        },
        onclose: () => reject(new Error("Payment window closed")),
      });
    });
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

      if (gateway === "stripe") {
        const initRes = await apiRequest("POST", `/api/ads/${campaign.id}/stripe/init-payment`);
        const init = await initRes.json() as { checkoutUrl?: string };
        if (!init.checkoutUrl) throw new Error("Stripe checkout could not be created");
        window.location.assign(init.checkoutUrl);
        return;
      }
      await payWithFlutterwave(campaign.id);
      toast({ title: "📣 Your ad is live!", description: "Payment verified and campaign activated." });
      setHeadline(""); setBody(""); setMediaUrl(""); setDestinationUrl("");
      await loadCampaigns();
    } catch (error) {
      toast({
        title: "Could not create ad",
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
        action: campaign.status === "active" ? "pause" : "resume",
      });
      await loadCampaigns();
    } catch (error) {
      toast({
        title: "Could not update ad",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  return (
    <AppLayout>
      <div className="mx-auto max-w-2xl px-4 py-6">
        <h1 className="flex items-center gap-2 text-2xl font-serif font-bold">
          <Megaphone className="h-6 w-6 text-primary" /> {t('nav.createAd', 'Create Ad')}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Run a dedicated sponsored post in other users&apos; feeds, clearly labeled
          “Sponsored”. This is separate from Boost, which promotes an existing post
          to your own audience.
        </p>

        <form
          className="mt-6 space-y-4 rounded-2xl border border-border/70 bg-card p-5 shadow-sm"
          onSubmit={(event) => { event.preventDefault(); void submit(); }}
        >
          <div>
            <label className={labelClass} htmlFor="ad-headline">Headline</label>
            <input id="ad-headline" className={inputClass} value={headline} maxLength={120}
              onChange={(e) => setHeadline(e.target.value)} placeholder="My new book is out" required />
          </div>
          <div>
            <label className={labelClass} htmlFor="ad-body">Ad text</label>
            <textarea id="ad-body" className={inputClass} value={body} maxLength={500} rows={3}
              onChange={(e) => setBody(e.target.value)} placeholder="Tell people why they should care…" required />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="ad-url">Destination URL</label>
              <input id="ad-url" className={inputClass} value={destinationUrl} type="url"
                onChange={(e) => setDestinationUrl(e.target.value)} placeholder="https://…" required />
            </div>
            <div>
              <label className={labelClass} htmlFor="ad-cta">Call to action</label>
              <input id="ad-cta" className={inputClass} value={callToAction} maxLength={30}
                onChange={(e) => setCallToAction(e.target.value)} />
            </div>
          </div>
          <div>
            <span className={labelClass}>Ad image (optional)</span>
            <ImageUploadField
              value={mediaUrl}
              onChange={setMediaUrl}
              onUploadingChange={setUploadingMedia}
              category="ad"
              label="Upload ad image"
              previewClassName="aspect-video"
            />
            <label className={`${labelClass} mt-2`} htmlFor="ad-media">…or paste an image URL</label>
            <input id="ad-media" className={inputClass} value={mediaUrl}
              onChange={(e) => setMediaUrl(e.target.value)} placeholder="https://…" />
          </div>

          <fieldset>
            <legend className={labelClass}>Targeting</legend>
            <label className={labelClass} htmlFor="ad-countries">Countries (comma-separated codes or names, blank = everywhere)</label>
            <input id="ad-countries" className={inputClass} value={countries}
              onChange={(e) => setCountries(e.target.value)} placeholder="NG, GB, US" />
            <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Target topics">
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
            <label className={`${labelClass} mt-3`} htmlFor="ad-audience">Audience</label>
            <select id="ad-audience" className={inputClass} value={audience}
              onChange={(e) => setAudience(e.target.value as Audience)}>
              <option value="everyone">Everyone on QuillHive</option>
              <option value="non_followers">People who don&apos;t follow me yet</option>
              <option value="followers">My followers</option>
            </select>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="ad-budget">Budget (USD, $5–$500)</label>
              <input id="ad-budget" className={inputClass} type="number" min={5} max={500} step={1}
                value={budgetUsd} onChange={(e) => setBudgetUsd(Number(e.target.value))} required />
            </div>
            <div>
              <label className={labelClass} htmlFor="ad-duration">Duration (days, 1–30)</label>
              <input id="ad-duration" className={inputClass} type="number" min={1} max={30} step={1}
                value={durationDays} onChange={(e) => setDurationDays(Number(e.target.value))} required />
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            Estimated reach: up to <strong>{estimatedImpressions.toLocaleString()}</strong> impressions
            over {durationDays} day{durationDays === 1 ? "" : "s"} ($5 per 1,000 impressions).
          </p>

          <fieldset>
            <legend className={labelClass}>Pay with</legend>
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
                  {option}{gateways[option] ? "" : " (not configured)"}
                </button>
              ))}
            </div>
          </fieldset>

          <Button type="submit" disabled={submitting || uploadingMedia || (!gateways.flutterwave && !gateways.stripe)} className="w-full gap-2 rounded-xl">
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            Pay ${budgetUsd} and run ad
          </Button>
        </form>

        <section className="mt-8" aria-label="My ads">
          <h2 className="text-lg font-semibold">{t('createAd.myAds', 'My Ads')}</h2>
          {campaigns.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">No ad campaigns yet.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {campaigns.map((campaign) => (
                <li key={campaign.id} className="rounded-xl border border-border/70 bg-card p-4 shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{campaign.headline}</p>
                      <p className="text-xs text-muted-foreground">
                        ${(campaign.budgetCents / 100).toFixed(2)} · {campaign.durationDays} days ·{" "}
                        {campaign.impressions.toLocaleString()}/{campaign.impressionCap.toLocaleString()} impressions ·{" "}
                        {campaign.clicks.toLocaleString()} clicks
                        {campaign.endsAt ? ` · ends ${new Date(campaign.endsAt).toLocaleDateString()}` : ""}
                      </p>
                    </div>
                    <Badge variant={campaign.status === "active" ? "default" : "secondary"} className="capitalize">
                      {campaign.status.replace("_", " ")}
                    </Badge>
                  </div>
                  {(campaign.status === "active" || campaign.status === "paused") && (
                    <Button type="button" variant="outline" size="sm" className="mt-3 gap-1.5"
                      onClick={() => void togglePause(campaign)}>
                      {campaign.status === "active"
                        ? <><Pause className="h-3.5 w-3.5" /> Pause</>
                        : <><Play className="h-3.5 w-3.5" /> Resume</>}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </AppLayout>
  );
}
