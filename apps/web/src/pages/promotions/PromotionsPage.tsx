import { useState, useEffect, useRef, useCallback } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { Zap, TrendingUp, Eye, MousePointerClick, Clock, CheckCircle2, XCircle, Plus, BarChart3, Megaphone } from "lucide-react";
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from "recharts";
import { BoostModal } from "@/components/boost/BoostModal";
import { PaymentStatusCard, type PaymentStatus } from "@/components/payments/PaymentStatusCard";
import { BackButton } from "@/components/ui/BackButton";
import { AppLayout } from "@/components/layout/AppLayout";
import { useAuthStore } from "@/store/auth";
import { getStoredToken, apiFetch } from "@/lib/api";
import { useFeature } from "@/lib/features";
import { useT } from "@/lib/i18n";
import { Link } from "wouter";

type Range = "7d" | "30d" | "90d" | "all";
type PlanKey = "starter" | "growth" | "spotlight";

interface CampaignRow {
  id: number;
  plan: string;
  status: string;
  postId: number;
  postTitle: string | null;
  boostStartsAt?: string | null;
  boostEndsAt: string | null;
  impressions?: number;
  createdAt: string;
  paidAmountCents?: number;
  grantedByAdminId?: number | null;
  adminNote?: string | null;
}

interface SpendPoint {
  date: string;
  amountCents: number;
}

interface Overview {
  totalSpendCents: number;
  activeCampaigns: number;
  totalImpressions: number;
  avgEngagementRate: number;
}

interface SpendBreakdown {
  type?: string;
  currency?: string;
  amountCents: number;
}

interface IncomeTransaction {
  id: number;
  amount: number;
  currency: string;
  source: string;
  description: string | null;
  date: string;
}

type PostOption = { id: number; title: string };

const PLAN_LABELS: Record<string, string> = {
  starter: "Starter Boost",
  growth: "Growth Boost",
  spotlight: "Spotlight",
};

const PLAN_COLORS: Record<string, string> = {
  starter: "bg-blue-500/20 text-blue-300",
  growth: "bg-purple-500/20 text-purple-300",
  spotlight: "bg-amber-500/20 text-amber-300",
};

/** Live means inside the paid window: a queued extension is not live yet. */
function isLive(c: CampaignRow): boolean {
  const now = new Date();
  return c.status === "approved" && !!c.boostEndsAt && new Date(c.boostEndsAt) > now
    && (!c.boostStartsAt || new Date(c.boostStartsAt) <= now);
}
function isQueued(c: CampaignRow): boolean {
  return c.status === "approved" && !!c.boostStartsAt && new Date(c.boostStartsAt) > new Date();
}

/** Returns true if the campaign has definitively ended */
function isExpired(c: CampaignRow): boolean {
  if (c.status === "expired") return true;
  if (c.status === "approved" && c.boostEndsAt && new Date(c.boostEndsAt) <= new Date()) return true;
  return false;
}

function StatusBadge({ status, endsAt, startsAt }: { status: string; endsAt: string | null; startsAt?: string | null }) {
  const t = useT();
  if (status === "paused") {
    return (
      <span className="flex items-center gap-1 text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded-full text-xs font-medium">
        <Clock className="w-3 h-3" /> {t("ui.paused", "Paused")}
      </span>
    );
  }
  if (status === "approved" && startsAt && new Date(startsAt) > new Date()) {
    return (
      <span className="flex items-center gap-1 text-sky-400 bg-sky-500/10 px-2 py-0.5 rounded-full text-xs font-medium">
        <Clock className="w-3 h-3" /> {t("ui.queued", "Queued")}
      </span>
    );
  }
  const expired = status === "expired" || (status === "approved" && endsAt && new Date(endsAt) <= new Date());

  if (status === "approved" && !expired) {
    return (
      <span className="flex items-center gap-1 text-green-400 bg-green-500/10 px-2 py-0.5 rounded-full text-xs font-medium">
        <CheckCircle2 className="w-3 h-3" /> {t("settings.activeStatus", "Active")}
      </span>
    );
  }
  if (expired) {
    return (
      <span className="flex items-center gap-1 text-muted-foreground bg-muted/40 px-2 py-0.5 rounded-full text-xs font-medium">
        <Clock className="w-3 h-3" /> {t("ui.expired", "Expired")}
      </span>
    );
  }
  if (status === "pending_payment" || status === "pending") {
    return (
      <span className="flex items-center gap-1 text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded-full text-xs font-medium">
        <Clock className="w-3 h-3" /> {t("groups.pending", "Pending")}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1 text-red-400 bg-red-500/10 px-2 py-0.5 rounded-full text-xs font-medium">
      <XCircle className="w-3 h-3" /> {status}
    </span>
  );
}

export default function PromotionsPage() {
  const t = useT();
  const creatorIncomeEnabled = useFeature("creator_income_enabled");
  const { token, user } = useAuthStore();
  const storedToken = getStoredToken();
  const [range, setRange] = useState<Range>("30d");
  const adsEnabled = useFeature('ads_enabled');
  const [campaigns, setCampaigns] = useState<CampaignRow[]>([]);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [trend, setTrend] = useState<SpendPoint[]>([]);
  const [spendByType, setSpendByType] = useState<SpendBreakdown[]>([]);
  const [spendByCurrency, setSpendByCurrency] = useState<SpendBreakdown[]>([]);
  const [transactions, setTransactions] = useState<IncomeTransaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [boostTarget, setBoostTarget] = useState<{ id: number; title: string; plan?: PlanKey } | null>(null);
  const [myPosts, setMyPosts] = useState<PostOption[]>([]);
  const [showPostPicker, setShowPostPicker] = useState(false);
  useEffect(() => {
    if (!showPostPicker) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setShowPostPicker(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [showPostPicker]);
  const [highlightedId, setHighlightedId] = useState<number | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus | null>(null);
  const [paymentStatusFailed, setPaymentStatusFailed] = useState(false);
  const campaignRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  // Parse ?highlight=<id> from URL and auto-scroll + pulse that row
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const highlightParam = params.get("highlight");
    if (!highlightParam) return;
    const id = parseInt(highlightParam, 10);
    if (Number.isNaN(id)) return;
    setHighlightedId(id);
    // Wait for campaigns to load and refs to attach before scrolling
    const tryScroll = () => {
      const el = campaignRefs.current.get(id);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        // Remove pulsing highlight after 3 seconds
        const timer = setTimeout(() => setHighlightedId(null), 3000);
        return timer;
      }
      return null;
    };
    // Retry a few times while campaigns are loading
    let attempts = 0;
    const interval = setInterval(() => {
      const timer = tryScroll();
      if (timer !== null || ++attempts > 20) clearInterval(interval);
    }, 150);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    setLoading(true);
    setLoadError(null);
    void apiFetch(`/api/analytics/creator/spending?range=${range}`, {
      credentials: "include",
      headers: { ...(storedToken ? { Authorization: `Bearer ${storedToken}` } : {}) },
    })
      .then(async r => { if (!r.ok) throw new Error(t("ui.couldNotLoadPromotions", "Could not load promotions ({{v1}}).", { v1: r.status })); return r.json(); })
      .then((data: {
        overview?: Overview;
        campaigns?: CampaignRow[];
        spendingTrend?: SpendPoint[];
        spendByType?: SpendBreakdown[];
        spendByCurrency?: SpendBreakdown[];
        transactions?: IncomeTransaction[];
      }) => {
        setOverview(data.overview ?? null);
        setCampaigns(Array.isArray(data.campaigns) ? data.campaigns : []);
        setTrend(Array.isArray(data.spendingTrend) ? data.spendingTrend : []);
        setSpendByType(Array.isArray(data.spendByType) ? data.spendByType : []);
        setSpendByCurrency(Array.isArray(data.spendByCurrency) ? data.spendByCurrency : []);
        setTransactions(Array.isArray(data.transactions) ? data.transactions : []);
      })
      .catch((err) => setLoadError(err instanceof Error ? err.message : 'Could not load promotions.'))
      .finally(() => setLoading(false));
  }, [range, storedToken, refreshKey]);

  useEffect(() => {
    void apiFetch("/api/boost/payment-methods", { credentials: "include" })
      .then(async r => {
        if (!r.ok) throw new Error(t("ui.paymentStatus2", "payment status {{v1}}", { v1: r.status }));
        return r.json() as Promise<PaymentStatus>;
      })
      .then(data => setPaymentStatus({
        flutterwave: Boolean(data.flutterwave),
        stripe: Boolean(data.stripe),
        modes: data.modes,
        anyConfigured: data.anyConfigured,
        diagnostics: data.diagnostics,
      }))
      // A failed check is not "not configured", say so plainly.
      .catch(() => setPaymentStatusFailed(true));
  }, []);

  useEffect(() => {
    if (!token) return;
    void apiFetch("/api/posts?mine=true&limit=20", {
      credentials: "include",
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(r => r.json())
      .then((d: { posts?: PostOption[] }) => setMyPosts(Array.isArray(d?.posts) ? d.posts : []))
      .catch(() => {});
  }, [token]);

  const handleCampaignAction = useCallback(async (campaign: CampaignRow, action: "pause" | "resume" | "cancel") => {
    setActionError(null);
    try {
      const res = await apiFetch(`/api/boost/${campaign.id}/${action}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...(storedToken ? { Authorization: `Bearer ${storedToken}` } : {}) },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? t("admin.couldNotBoost", "Could not {{v1}} boost", { v1: action }));
      setRefreshKey(k => k + 1);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("admin.couldNotBoost", "Could not {{v1}} boost", { v1: action }));
    }
  }, [storedToken]);

  const activeCampaigns = campaigns.filter(isLive);
  const pastCampaigns = campaigns.filter(c => !isLive(c));

  const trendData = trend.map(p => ({
    date: new Date(p.date).toLocaleDateString("en-US", { month: "short", day: "numeric" }),
    spend: parseFloat((p.amountCents / 100).toFixed(2)),
  }));

  const handleBoostPickerOpen = useCallback(() => {
    if (myPosts.length === 1) {
      setBoostTarget(myPosts[0]);
    } else {
      setShowPostPicker(true);
    }
  }, [myPosts]);

  const registerRef = useCallback((id: number, el: HTMLDivElement | null) => {
    if (el) {
      campaignRefs.current.set(id, el);
    } else {
      campaignRefs.current.delete(id);
    }
  }, []);

  return (
    <AppLayout><div className="mx-auto max-w-5xl py-2">
      <BackButton fallback="/workspace" />
      <div className="mb-8 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <Zap className="w-6 h-6 text-amber-400" />
            {t("ui.myPromotions", "My Promotions")}
          </h1>
          <p className="text-muted-foreground text-sm mt-1">{t("ui.trackYourBoostCampaignsSpendAnd", "Track your boost campaigns, spend, and reach")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <div className="flex bg-muted/40 border border-border rounded-xl overflow-hidden">
            {(["7d", "30d", "90d", "all"] as Range[]).map(r => (
              <button
                key={r}
                onClick={() => setRange(r)}
                className={`px-3 py-1.5 text-xs font-medium transition-colors ${range === r ? "bg-amber-500 text-black" : "text-muted-foreground hover:text-foreground"}`}
              >
                {r === "all" ? t("motion.all", "All") : r}
              </button>
            ))}
          </div>
          {adsEnabled && (
          <Link
            href="/ads/new"
            className="flex items-center gap-2 bg-emerald-500 hover:bg-emerald-400 text-black font-bold px-4 py-2 rounded-xl transition-colors text-sm"
          >
            <Megaphone className="w-4 h-4" />
            {t("nav.createAd", "Create Ad")}
          </Link>
          )}
          <button
            onClick={handleBoostPickerOpen}
            className="flex items-center gap-2 bg-amber-500 hover:bg-amber-400 text-black font-bold px-4 py-2 rounded-xl transition-colors text-sm"
          >
            <Plus className="w-4 h-4" />
            {t("ui.boostAPost_a431e0", "Boost a Post")}
          </button>
        </div>
      </div>

      {loadError && !loading && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300" role="alert">
          <span>{loadError} {t("ui.thisIsALoadingProblemNot", "This is a loading problem, not empty promotions.")}</span>
          <button type="button" className="font-semibold underline" onClick={() => setRefreshKey(k => k + 1)}>{t("common.retry", "Retry")}</button>
        </div>
      )}
      {actionError && (
        <div className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">{actionError}</div>
      )}
      <PaymentStatusCard
        status={paymentStatus}
        loadFailed={paymentStatusFailed}
        isAdmin={user?.role === "admin" || user?.role === "super_admin"}
      />
      {loading ? (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="bg-muted/40 border border-border rounded-xl p-4 animate-pulse h-24" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
          <StatCard
            label={t("ui.totalSpent", "Total Spent")}
            value={`$${((overview?.totalSpendCents ?? 0) / 100).toFixed(2)}`}
            icon={<Zap className="w-4 h-4 text-amber-400" />}
            sub="USD"
          />
          <StatCard
            label={t("ui.activeCampaigns", "Active Campaigns")}
            value={String(activeCampaigns.length)}
            icon={<TrendingUp className="w-4 h-4 text-green-400" />}
            sub="running now"
          />
          <StatCard
            label={t("ui.totalImpressions", "Total Impressions")}
            value={formatNum(overview?.totalImpressions ?? 0)}
            icon={<Eye className="w-4 h-4 text-blue-400" />}
            sub="boosted views"
          />
          <StatCard
            label={t("ui.avgEngagement", "Avg Engagement")}
            value={`${(overview?.avgEngagementRate ?? 0).toFixed(1)}%`}
            icon={<MousePointerClick className="w-4 h-4 text-purple-400" />}
            sub="engagement rate"
          />
        </div>
      )}

      {trendData.length > 0 && (
        <div className="bg-muted/40 border border-border rounded-2xl p-5 mb-8">
          <h2 className="text-foreground font-semibold mb-4 flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-amber-400" />
            {t("ui.spendOverTime", "Spend Over Time")}
          </h2>
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={trendData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#ffffff10" />
              <XAxis dataKey="date" stroke="#ffffff30" tick={{ fill: "#ffffff60", fontSize: 11 }} />
              <YAxis stroke="#ffffff30" tick={{ fill: "#ffffff60", fontSize: 11 }} tickFormatter={v => `$${v}`} />
              <Tooltip
                contentStyle={{ background: "#1a1a1a", border: "1px solid #333", borderRadius: 8, color: "#fff" }}
                formatter={(v: number) => [`$${v}`, "Spend"]}
              />
              <Line type="monotone" dataKey="spend" stroke="#f59e0b" strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2 mb-8">
        <section className="bg-muted/40 border border-border rounded-xl p-5">
          <h2 className="text-foreground font-semibold mb-4">{t("ui.spendByPromotionType", "Spend by promotion type")}</h2>
          {spendByType.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("ui.noPromotionSpendInThisPeriod", "No promotion spend in this period.")}</p>
          ) : (
            <div className="space-y-3">
              {spendByType.map(item => (
                <div key={item.type}>
                  <div className="flex justify-between gap-3 text-sm mb-1">
                    <span className="text-foreground/70">{PLAN_LABELS[item.type ?? ""] ?? item.type}</span>
                    <span className="text-foreground font-medium">${((item.amountCents ?? 0) / 100).toFixed(2)}</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                    <div
                      className="h-full rounded-full bg-amber-400"
                      style={{ width: `${Math.min(100, (item.amountCents / Math.max(...spendByType.map(entry => entry.amountCents), 1)) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
        <section className="bg-muted/40 border border-border rounded-xl p-5">
          <h2 className="text-foreground font-semibold mb-4">{t("ui.spendByCurrency", "Spend by currency")}</h2>
          {spendByCurrency.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("ui.noCurrencyTotalsInThisPeriod", "No currency totals in this period.")}</p>
          ) : (
            <div className="divide-y divide-white/10">
              {spendByCurrency.map(item => (
                <div key={item.currency} className="flex items-center justify-between py-2.5 text-sm">
                  <span className="text-muted-foreground">{item.currency}</span>
                  <span className="text-foreground font-medium">{item.currency} {(item.amountCents / 100).toFixed(2)}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {activeCampaigns.length > 0 && (
        <div className="mb-8">
          <h2 className="text-foreground font-semibold mb-4 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-green-400" />
            {t("ui.activeCampaigns", "Active Campaigns")}
          </h2>
          <div className="space-y-3">
            {activeCampaigns.map(c => (
              <CampaignCard
                key={c.id}
                campaign={c}
                highlighted={highlightedId === c.id}
                onBoost={(post, plan) => setBoostTarget({ ...post, plan })}
                onAction={handleCampaignAction}
                registerRef={el => registerRef(c.id, el)}
              />
            ))}
          </div>
        </div>
      )}

      <div>
        <h2 className="text-foreground font-semibold mb-4 flex items-center gap-2">
          <Clock className="w-4 h-4 text-muted-foreground" />
          {t("ui.campaignHistory", "Campaign History")}
          {pastCampaigns.length > 0 && (
            <span className="text-xs text-muted-foreground font-normal">({pastCampaigns.length})</span>
          )}
        </h2>
        {campaigns.length === 0 && !loading ? (
          <div className="bg-muted/40 border border-border rounded-2xl p-12 text-center">
            <div className="w-16 h-16 bg-amber-500/10 rounded-full flex items-center justify-center mx-auto mb-4">
              <Zap className="w-8 h-8 text-amber-400" />
            </div>
            <h3 className="text-foreground font-bold text-lg mb-2">{t("ui.noCampaignsYet", "No campaigns yet")}</h3>
            <p className="text-muted-foreground text-sm mb-6 max-w-xs mx-auto">
              {t("ui.boostAPostToAmplifyYour", "Boost a post to amplify your reach with a 3.5× visibility multiplier in the discovery feed.")}
            </p>
            <button
              onClick={handleBoostPickerOpen}
              className="flex items-center gap-2 bg-amber-500 hover:bg-amber-400 text-black font-semibold text-sm px-4 py-2 rounded-lg transition-colors mx-auto"
            >
              <Zap className="w-4 h-4" />
              {t("ui.boostYourFirstPost", "Boost Your First Post")}
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {pastCampaigns.map(c => (
              <CampaignCard
                key={c.id}
                campaign={c}
                highlighted={highlightedId === c.id}
                onBoost={(post, plan) => setBoostTarget({ ...post, plan })}
                onAction={handleCampaignAction}
                registerRef={el => registerRef(c.id, el)}
              />
            ))}
          </div>
        )}
      </div>

      {creatorIncomeEnabled && (
      <section className="mt-8">
        <h2 className="text-foreground font-semibold mb-4">{t("ui.incomeTransactions", "Income transactions")}</h2>
        {transactions.length === 0 ? (
          <div className="bg-muted/40 border border-border rounded-xl p-8 text-center">
            <p className="text-muted-foreground text-sm">{t("ui.noIncomeTransactionsInThisPeriod", "No income transactions in this period.")}</p>
          </div>
        ) : (
          <div className="overflow-x-auto bg-muted/40 border border-border rounded-xl">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-muted-foreground text-xs">
                  <th className="p-3 text-start font-medium">{t("ui.date", "Date")}</th>
                  <th className="p-3 text-start font-medium">{t("income.source", "Source")}</th>
                  <th className="p-3 text-start font-medium hidden md:table-cell">{t("series.description", "Description")}</th>
                  <th className="p-3 text-end font-medium">{t("income.amount", "Amount")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10">
                {transactions.map(transaction => (
                  <tr key={transaction.id}>
                    <td className="p-3 text-muted-foreground whitespace-nowrap"><Timestamp value={transaction.date} mode="date" /></td>
                    <td className="p-3 text-foreground/70 capitalize">{transaction.source}</td>
                    <td className="p-3 text-muted-foreground hidden md:table-cell">{transaction.description ?? "-"}</td>
                    <td className="p-3 text-end text-emerald-400 font-medium whitespace-nowrap">
                      +{transaction.currency} {transaction.amount.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      )}

      {showPostPicker && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4" onClick={() => setShowPostPicker(false)}>
          <div role="dialog" aria-modal="true" aria-labelledby="boost-picker-title" onClick={event => event.stopPropagation()} className="bg-card border border-border rounded-2xl w-full max-w-md p-5 shadow-2xl">
            <h2 id="boost-picker-title" className="text-foreground font-bold mb-4">{t("ui.selectAPostToBoost", "Select a Post to Boost")}</h2>
            {myPosts.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("ui.noPostsFoundCreateAPost", "No posts found. Create a post first.")}</p>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {myPosts.map(p => (
                  <button
                    key={p.id}
                    onClick={() => { setBoostTarget(p); setShowPostPicker(false); }}
                    className="w-full text-start p-3 rounded-xl bg-muted/40 hover:bg-muted border border-border transition-colors"
                  >
                    <p className="text-foreground text-sm font-medium line-clamp-2">{p.title ?? t("ui.untitledPost", "Untitled post")}</p>
                    <p className="text-muted-foreground text-xs mt-1">{t("ui.post_8ae5f2", "Post #")}{p.id}</p>
                  </button>
                ))}
              </div>
            )}
            <button
              onClick={() => setShowPostPicker(false)}
              className="mt-4 w-full py-2 text-muted-foreground hover:text-foreground text-sm transition-colors"
            >
              {t("common.cancel", "Cancel")}
            </button>
          </div>
        </div>
      )}

      {boostTarget && (
        <BoostModal
          postId={boostTarget.id}
          postTitle={boostTarget.title ?? t("ui.post2", "Post #{{v1}}", { v1: boostTarget.id })}
          defaultPlan={boostTarget.plan}
          onClose={() => setBoostTarget(null)}
          onSuccess={() => {
            setBoostTarget(null);
            setRange(r => r);
          }}
        />
      )}
    </div></AppLayout>
  );
}

function StatCard({ label, value, icon, sub }: { label: string; value: string; icon: React.ReactNode; sub: string }) {
  return (
    <div className="bg-muted/40 border border-border rounded-xl p-4">
      <div className="flex items-center gap-2 mb-2">
        {icon}
        <span className="text-xs text-muted-foreground">{label}</span>
      </div>
      <div className="text-2xl font-bold text-foreground">{value}</div>
      <div className="text-xs text-muted-foreground mt-1">{sub}</div>
    </div>
  );
}

function CampaignCard({
  campaign,
  highlighted,
  onBoost,
  onAction,
  registerRef,
}: {
  campaign: CampaignRow;
  highlighted: boolean;
  onBoost: (post: PostOption, plan: PlanKey) => void;
  onAction: (campaign: CampaignRow, action: "pause" | "resume" | "cancel") => void;
  registerRef: (el: HTMLDivElement | null) => void;
}) {
  const t = useT();
  const active = isLive(campaign);
  const expired = isExpired(campaign);
  const planClass = PLAN_COLORS[campaign.plan] ?? "bg-muted text-muted-foreground";
  const spent = campaign.paidAmountCents ? `$${(campaign.paidAmountCents / 100).toFixed(2)}` : "-";

  return (
    <div
      ref={registerRef}
      className={[
        "bg-muted/40 border rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-all duration-300",
        highlighted
          ? "border-amber-400 ring-2 ring-amber-400/50 animate-pulse"
          : "border-border",
      ].join(" ")}
      // Stop pulsing after CSS animation ends (belt-and-suspenders)
      style={highlighted ? { animationDuration: "1s", animationIterationCount: 3 } : undefined}
    >
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1">
          <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${planClass}`}>
            {PLAN_LABELS[campaign.plan] ?? campaign.plan}
          </span>
          {campaign.grantedByAdminId ? <span className="flex items-center gap-1 rounded-full bg-cyan-500/15 px-2 py-0.5 text-xs font-medium text-cyan-300"><Zap className="h-3 w-3" /> {t("ui.adminBoosted", "Admin boosted")}</span> : null}
          <StatusBadge status={campaign.status} endsAt={campaign.boostEndsAt} startsAt={campaign.boostStartsAt} />
        </div>
        <p className="text-foreground font-medium text-sm line-clamp-1 mt-1">
          {campaign.postTitle ?? t("ui.post", "Post #{{v1}}", { v1: campaign.postId })}
        </p>
        <div className="flex items-center gap-4 mt-1">
          <Timestamp value={campaign.createdAt} mode="date" className="text-xs text-muted-foreground" />
          {campaign.boostEndsAt && (
            <span className="text-xs text-muted-foreground">
              {active ? t("dashboard.boostEnds", "Ends") : t("ui.ended", "Ended")} {new Date(campaign.boostEndsAt).toLocaleDateString()}
            </span>
          )}
          <span className={`text-xs font-medium ${campaign.grantedByAdminId ? "text-cyan-300" : "text-amber-400"}`}>{campaign.grantedByAdminId ? t("ui.free", "Free") : spent}</span>
          {typeof campaign.impressions === "number" && campaign.boostStartsAt && (
            <span className="text-xs text-muted-foreground">{formatNum(campaign.impressions)} {t("ui.viewsDuringBoost", "views during boost")}</span>
          )}
        </div>
      </div>

      {(active || campaign.status === "paused" || isQueued(campaign)) && (
        <div className="flex items-center gap-2">
          {active && (
            <button onClick={() => onAction(campaign, "pause")} className="text-xs px-3 py-1.5 rounded-lg bg-muted hover:bg-white/15 text-muted-foreground font-medium">{t("ui.pause", "Pause")}</button>
          )}
          {campaign.status === "paused" && (
            <button onClick={() => onAction(campaign, "resume")} className="text-xs px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/35 text-amber-300 font-medium">{t("ui.resume", "Resume")}</button>
          )}
          <button onClick={() => onAction(campaign, "cancel")} className="text-xs px-3 py-1.5 rounded-lg bg-muted hover:bg-red-500/20 text-muted-foreground hover:text-red-300 font-medium">{t("common.cancel", "Cancel")}</button>
        </div>
      )}
      {/* Show "Boost Again →" for any non-active campaign that has a known post */}
      {!active && campaign.status !== "paused" && !isQueued(campaign) && campaign.postTitle && (
        <button
          onClick={() => onBoost(
            { id: campaign.postId, title: campaign.postTitle! },
            (campaign.plan as PlanKey) ?? "growth",
          )}
          className={[
            "flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap font-medium",
            expired
              ? "bg-amber-500/20 hover:bg-amber-500/35 text-amber-300 border border-amber-500/20"
              : "bg-muted hover:bg-white/15 text-muted-foreground",
          ].join(" ")}
        >
          <Zap className="w-3 h-3" />
          {t("ui.boostAgain", "Boost Again →")}
        </button>
      )}
    </div>
  );
}

function formatNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}
