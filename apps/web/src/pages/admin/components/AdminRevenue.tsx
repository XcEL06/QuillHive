import { useEffect, useState } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { Check, Eye, RefreshCw, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { AdminOverviewStats } from "./AdminOverviewStats";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import { adminLabel } from "./adminLabels";
import { useT } from "@/lib/i18n";
import { useFeature } from "@/lib/features";

export default function AdminRevenue({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const creatorIncomeEnabled = useFeature("creator_income_enabled");
  const fetchAdmin = useAdminFetch(token);
  const [boosts, setBoosts] = useState<any[]>([]);
  const [ads, setAds] = useState<any[]>([]);
  const [adTotals, setAdTotals] = useState<any>(null);
  const [boostTotals, setBoostTotals] = useState<any>(null);
  const [withdrawals, setWithdrawals] = useState<any[]>([]);
  const [serviceRefunds, setServiceRefunds] = useState<any[]>([]);
  const [serviceRefundTotals, setServiceRefundTotals] = useState<Record<string, number>>({});
  const [serviceRefundsError, setServiceRefundsError] = useState<string | null>(null);
  const [withdrawalsError, setWithdrawalsError] = useState<string | null>(null);
  const [adsError, setAdsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  const load = async () => {
    setLoading(true);
    try {
      const data = await fetchAdmin("/api/boost/admin"); setBoosts(Array.isArray(data?.requests) ? data.requests : []); setBoostTotals(data?.totals ?? null);
      try {
        const withdrawData = await fetchAdmin("/api/payments/earnings/withdrawals/admin");
        setWithdrawals(Array.isArray(withdrawData?.requests) ? withdrawData.requests : []);
        setWithdrawalsError(null);
      } catch (err) {
        setWithdrawals([]);
        setWithdrawalsError(err instanceof Error ? err.message : "Could not load withdrawal requests");
      }
      try {
        const refundData = await fetchAdmin("/api/payments/earnings/refunds/admin");
        setServiceRefunds(Array.isArray(refundData?.refunds) ? refundData.refunds : []);
        setServiceRefundTotals(refundData?.totalsByCurrencyCents ?? {});
        setServiceRefundsError(null);
      } catch (err) {
        setServiceRefunds([]);
        setServiceRefundsError(err instanceof Error ? err.message : "Could not load service refunds");
      }
      try {
        const adData = await fetchAdmin("/api/ads/admin");
        setAds(Array.isArray(adData?.campaigns) ? adData.campaigns : []);
        setAdTotals(adData?.totals ?? null);
        setAdsError(null);
      } catch (err) {
        setAds([]);
        setAdsError(err instanceof Error ? err.message : "Could not load ad campaigns");
      }
    }
    catch (err) { toast({ title: t("admin.couldNotLoadBoostRequests", "Could not load boost requests"), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [fetchAdmin]);
  const act = async (id: number, action: "approve" | "reject" | "revoke") => {
    if (!window.confirm(action === "approve"
      ? t("admin.approveBoostItGoesLiveImmediately", "Approve boost #{{v1}}? It goes live immediately and starts using its paid window.", { v1: id })
      : t("admin.boostAProRataRefundCredit", "{{v1}} boost #{{v2}}? {{v3}} a pro-rata refund credit is recorded for any unused paid time.", { v1: action === "revoke" ? "Revoke" : "Reject", v2: id, v3: action === "revoke" ? "It stops delivering now and" : "It will not run and" }))) return;
    try { await fetchAdmin(`/api/boost/${id}/${action}`, { method: "POST", body: JSON.stringify({}) }); toast({ title: t("admin.boost", "Boost {{v1}}", { v1: action === "approve" ? "approved" : action === "revoke" ? "revoked" : "rejected" }) }); await load(); }
    catch (err) { toast({ title: t("admin.couldNotBoost", "Could not {{v1}} boost", { v1: action }), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }); }
  };
  const openPostPreview = (postId: number) => setInspectTarget({ kind: "post", id: postId });
  const rejectAd = async (ad: any) => {
    const note = window.prompt(t("admin.rejectAdAProRataRefund", "Reject ad #{{v1}} \"{{v2}}\"? A pro-rata refund credit for the unused campaign will be recorded. Admin note (optional):", { v1: ad.id, v2: ad.headline }), "");
    if (note === null) return;
    try {
      const result = await fetchAdmin(`/api/ads/${ad.id}/reject`, { method: "POST", body: JSON.stringify({ adminNote: note || undefined }) });
      toast({ title: t("admin.adRejected", "Ad rejected"), description: result?.refundCreditCents > 0 ? t("admin.refundCreditOwed", "Refund credit owed: ${{v1}}", { v1: (result.refundCreditCents / 100).toFixed(2) }) : "No refund credit owed." });
      await load();
    } catch (err) { toast({ title: t("admin.couldNotRejectAd", "Could not reject ad"), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }); }
  };
  const markBoostRefundPaid = async (boost: any) => {
    if (!window.confirm(t("admin.markTheRefundCreditForBoost", "Mark the ${{v1}} refund credit for boost #{{v2}} as paid out? Only do this after the money has actually been sent, this closes the credit and notifies the buyer.", { v1: (boost.refundCreditCents / 100).toFixed(2), v2: boost.id }))) return;
    try { await fetchAdmin(`/api/boost/${boost.id}/refund`, { method: "PATCH", body: JSON.stringify({}) }); toast({ title: t("admin.boostRefundMarkedPaid", "Boost refund marked paid") }); await load(); }
    catch (err) { toast({ title: t("admin.couldNotMarkRefundPaid", "Could not mark refund paid"), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }); }
  };
  const markAdRefundPaid = async (ad: any) => {
    if (!window.confirm(t("admin.markTheRefundCreditForAd", "Mark the ${{v1}} refund credit for ad #{{v2}} as paid out? Only do this after the money has actually been sent, this closes the credit and notifies the advertiser.", { v1: (ad.refundCreditCents / 100).toFixed(2), v2: ad.id }))) return;
    try { await fetchAdmin(`/api/ads/${ad.id}/refund`, { method: "PATCH", body: JSON.stringify({}) }); await load(); }
    catch (err) { toast({ title: t("admin.couldNotMarkRefundPaid", "Could not mark refund paid"), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }); }
  };
  const markServiceRefundPaid = async (refund: any) => {
    if (!window.confirm(t("admin.markTheServiceRefundAsPaid", "Mark the {{v1}} {{v2}} service refund ({{v3}}) as paid out? Only do this after refunding in the {{v4}} dashboard, this closes the credit and notifies the buyer.", { v1: refund.currency, v2: Number(refund.amount).toFixed(2), v3: adminLabel(refund.provider), v4: refund.provider === "stripe" ? "Stripe" : "Flutterwave" }))) return;
    try { await fetchAdmin(`/api/payments/earnings/refunds/${refund.kind}/${refund.id}`, { method: "PATCH", body: JSON.stringify({}) }); toast({ title: t("admin.serviceRefundMarkedPaid", "Service refund marked paid") }); await load(); }
    catch (err) { toast({ title: t("admin.couldNotMarkRefundPaid", "Could not mark refund paid"), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }); }
  };
  const actWithdraw = async (id: number, action: "approved" | "paid" | "rejected") => {
    if (!window.confirm(action === "paid"
      ? t("admin.markWithdrawalAsPaidOnlyDo", "Mark withdrawal #{{v1}} as paid? Only do this after the money has actually been sent to the creator.", { v1: id })
      : action === "rejected"
        ? t("admin.rejectWithdrawalTheReservedAmountReturns", "Reject withdrawal #{{v1}}? The reserved amount returns to the creator's withdrawable balance.", { v1: id })
        : t("admin.approveWithdrawalItStaysReservedUntil", "Approve withdrawal #{{v1}}? It stays reserved until you pay it out-of-band and mark it paid.", { v1: id }))) return;
    try {
      await fetchAdmin(`/api/payments/earnings/withdrawals/${id}`, { method: "PATCH", body: JSON.stringify({ action }) });
      toast({ title: t("admin.withdrawal", "Withdrawal {{v1}}", { v1: adminLabel(action).toLowerCase() }) });
      await load();
    } catch (err) { toast({ title: t("admin.couldNotWithdrawal", "Could not {{v1}} withdrawal", { v1: action }), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }); }
  };
  // Creator-earnings queues (withdrawals, Workspace service refunds) are
  // hidden while creator_income is off, unless real records or a load
  // error need admin settlement. Records and admin API access are
  // preserved either way; turning earnings on restores the full queues.
  // Boost/Ad money below is platform revenue, separate from earnings.
  const showWithdrawals = creatorIncomeEnabled || withdrawals.length > 0 || Boolean(withdrawalsError);
  const showServiceRefunds = creatorIncomeEnabled || serviceRefunds.length > 0 || Boolean(serviceRefundsError);
  const pendingBoosts = boostTotals?.pendingCount ?? boosts.filter(boost => boost.status === "pending").length;
  const approvedBoosts = boostTotals?.activeCount ?? 0;
  const paidCents = boostTotals?.paidCents ?? 0;

  return <>
    <AdminOverviewStats items={[
      { label: t("admin.boostRequests", "Boost requests"), value: boostTotals?.totalCount ?? boosts.length, detail: t("admin.allRecordsShownBelow", "All records · {{v1}} shown below", { v1: boosts.length }) },
      { label: t("ui.awaitingReview", "Awaiting review"), value: pendingBoosts, detail: "Pending decision (unpaid checkouts excluded)" },
      { label: t("admin.liveBoosts", "Live boosts"), value: approvedBoosts, detail: "Approved and inside their window now" },
      { label: t("admin.boostPaymentsReceived", "Boost payments received"), value: `$${(paidCents / 100).toFixed(2)}`, detail: "Platform revenue, gross paid, all boosts, not user earnings" },
      { label: t("admin.boostRefundCreditsOwed", "Boost refund credits owed"), value: `$${(((boostTotals?.refundOwedCents) || 0) / 100).toFixed(2)}`, detail: t("admin.alreadyPaidOut", "${{v1}} already paid out", { v1: (((boostTotals?.refundPaidCents) || 0) / 100).toFixed(2) }) },
      { label: t("admin.adRevenuePaidCampaigns", "Ad platform revenue (paid campaigns)"), value: `$${(((adTotals?.paidCents) || 0) / 100).toFixed(2)}`, detail: `${adTotals?.activeCount ?? 0} active · ${adTotals?.suspendedCount ?? 0} suspended · not user earnings` },
      { label: t("admin.adRefundCreditsOwed", "Ad refund credits owed"), value: `$${(((adTotals?.refundOwedCents) || 0) / 100).toFixed(2)}` },
      ...(showServiceRefunds ? [{ label: t("admin.workspaceServiceRefundsOwed", "Workspace service refunds owed"), value: Object.keys(serviceRefundTotals).length ? Object.entries(serviceRefundTotals).map(([cur, cents]) => `${cur} ${(Number(cents) / 100).toFixed(2)}`).join(" · ") : "0", detail: `${serviceRefunds.length} owed · Flutterwave + Stripe` }] : []),
    ]} />
    <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
    <div className="flex items-center justify-between gap-3 border-b border-border/70 px-4 py-3 sm:px-5"><div><h2 className="text-sm font-semibold">{t("admin.boostRequests", "Boost requests")}</h2><p className="text-xs text-muted-foreground">{t("admin.paidPromotionRequestsOpenOneTo", "Paid promotion requests. Open one to inspect the post inline before deciding.")} Platform revenue, separate from creator earnings.</p></div><button onClick={() => void load()} title={t("ui.refresh", "Refresh")} className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"><RefreshCw className="h-4 w-4" /></button></div>
    {loading ? <p className="p-8 text-sm text-muted-foreground">{t("admin.loadingRequests", "Loading requests...")}</p> : boosts.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">{t("admin.noBoostRequests", "No boost requests.")}</p> : <div className="divide-y divide-border/60">{boosts.map((b) => <div key={b.id} className="px-5 py-4 text-sm">
      <div className="flex items-start justify-between gap-3"><button type="button" disabled={!b.postId} onClick={() => b.postId && openPostPreview(b.postId)} className="min-w-0 text-start hover:underline disabled:no-underline"><div className="flex flex-wrap items-center gap-2"><p className="font-medium">#{b.id} · {adminLabel(b.plan)} plan</p><Badge variant={b.status === "pending" ? "secondary" : "outline"} className="text-[10px]">{adminLabel(b.status)}</Badge></div><p className="mt-1 truncate text-muted-foreground">{b.postTitle ?? "Post unavailable"} · {b.authorDisplayName ?? b.authorUsername ?? "Creator unavailable"}</p><p className="mt-1 text-xs text-muted-foreground">{b.paidAmountCents != null ? `$${(b.paidAmountCents / 100).toFixed(2)} paid${b.provider ? ` via ${adminLabel(b.provider)}` : ""}` : t("ui.paymentPending", "Payment pending")} · <Timestamp value={b.createdAt} mode="date" /></p></button>
      <div className="flex shrink-0 items-center gap-1">
        {b.postId && <button type="button" onClick={() => openPostPreview(b.postId)} title={t("ui.inspectPost", "Inspect post")} aria-label={t("admin.inspectPostInsideAdmin", "Inspect post {{v1}} inside Admin", { v1: b.postId })} className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"><Eye className="h-4 w-4" /></button>}
        {b.status === "pending" && <><button onClick={() => void act(b.id, "approve")} title={t("ui.approve", "Approve")} className="rounded-lg p-2 text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400"><Check className="h-4 w-4" /></button><button onClick={() => void act(b.id, "reject")} title={t("ui.reject", "Reject")} className="rounded-lg p-2 text-destructive hover:bg-destructive/10"><X className="h-4 w-4" /></button></>}
      </div>
      {(b.status === "approved" || b.status === "paused") && <button onClick={() => void act(b.id, "revoke")} className="text-xs text-destructive hover:underline">{t("settings.revoke", "Revoke")}</button>}
      {b.refundStatus === "credit_owed" && b.refundCreditCents > 0 && <span className="text-xs text-amber-600 dark:text-amber-400">{t("ui.refundCredit", "Refund credit $")}{(b.refundCreditCents / 100).toFixed(2)} owed <button onClick={() => void markBoostRefundPaid(b)} className="text-emerald-600 hover:underline dark:text-emerald-400">{t("admin.markRefundPaid", "Mark refund paid")}</button></span>}
      {b.refundStatus === "refunded" && b.refundCreditCents > 0 && <span className="text-xs text-muted-foreground">{t("ui.refundCredit", "Refund credit $")}{(b.refundCreditCents / 100).toFixed(2)} paid</span>}</div>
    </div>)}</div>}
    </section>
    <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
      <div className="flex items-center justify-between gap-3 border-b border-border/70 px-4 py-3 sm:px-5"><div><h2 className="text-sm font-semibold">{t("admin.adCampaignsCreateAd", "Ad campaigns (Create Ad)")}</h2><p className="text-xs text-muted-foreground">{t("admin.advertiserCampaignsSpendAndDeliverySo", "Advertiser campaigns, spend and delivery so far.")} Platform revenue, separate from creator earnings.</p></div><button onClick={() => void load()} title={t("ui.refresh", "Refresh")} className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"><RefreshCw className="h-4 w-4" /></button></div>
      {loading ? <p className="p-8 text-sm text-muted-foreground">{t("admin.loadingAdCampaigns", "Loading ad campaigns...")}</p> : ads.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">{t("admin.noAdCampaigns", "No ad campaigns.")}</p> : <div className="divide-y divide-border/60">{ads.map((ad) => <div key={ad.id} className="px-5 py-4 text-sm">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2"><p className="font-medium">#{ad.id} · {ad.headline}</p><Badge variant={ad.status === "active" ? "default" : "secondary"} className="text-[10px]">{adminLabel(ad.status)}</Badge></div>
            <p className="mt-1 truncate text-muted-foreground">{ad.body}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {ad.advertiserId ? <button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: ad.advertiserId })}>{ad.advertiserDisplayName ?? ad.advertiserUsername}</button> : ad.advertiserDisplayName ?? ad.advertiserUsername} · ${(ad.budgetCents / 100).toFixed(2)} budget
              {ad.paidAmountCents != null ? t("admin.paidVia", "· ${{v1}} paid via {{v2}}", { v1: (ad.paidAmountCents / 100).toFixed(2), v2: adminLabel(ad.paymentGateway, "Gateway") }) : t("admin.unpaid", "· unpaid")}
              {" "}· {ad.impressions.toLocaleString()}/{ad.impressionCap.toLocaleString()} {t("ui.impressions", "impressions ·")} {ad.clicks.toLocaleString()} {t("ui.clicks", "clicks")}
              {ad.endsAt ? t("ui.ends", "· ends {{v1}}", { v1: new Date(ad.endsAt).toLocaleDateString() }) : ""}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              
              {t("admin.targeting", "Targeting:")} {ad.targeting?.countries?.length ? ad.targeting.countries.join(", ").toUpperCase() : t("admin.allCountries", "all countries")}
              {" "}· {ad.targeting?.topics?.length ? ad.targeting.topics.join(", ") : t("admin.allTopics", "all topics")}
              {" "}· {adminLabel(ad.targeting?.audience, "Everyone")}
              {" "}{t("admin.advertiserDestinationExternalSiteOpensIn", "· Advertiser destination (external site, opens in a new tab):")} <a href={ad.destinationUrl} target="_blank" rel="noopener noreferrer" className="underline">{ad.destinationUrl}</a>
            </p>
            {ad.refundCreditCents > 0 && <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">{t("ui.refundCredit", "Refund credit $")}{(ad.refundCreditCents / 100).toFixed(2)}, {ad.refundStatus === "refunded" ? "paid" : "owed"}</p>}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            {["pending_payment", "active", "paused", "suspended"].includes(ad.status) && <button onClick={() => void rejectAd(ad)} className="text-xs text-destructive hover:underline">{t("admin.rejectRevoke", "Reject / revoke")}</button>}
            {ad.refundStatus === "credit_owed" && ad.refundCreditCents > 0 && <button onClick={() => void markAdRefundPaid(ad)} className="text-xs text-emerald-600 hover:underline dark:text-emerald-400">{t("admin.markRefundPaid", "Mark refund paid")}</button>}
          </div>
        </div>
      </div>)}</div>}
    </section>
    {showServiceRefunds && <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
      <div className="border-b border-border/70 px-4 py-3 sm:px-5"><h2 className="text-sm font-semibold">{t("admin.workspaceServiceRefundsOwed", "Workspace service refunds owed")}</h2><p className="text-xs text-muted-foreground">{t("admin.cancelledPaidCommissionsAndDuplicatePayments", "Cancelled paid commissions and duplicate payments, Flutterwave and Stripe. Refund in the provider dashboard first, then mark paid, there is no automated gateway refund.")}{!creatorIncomeEnabled && " Creator earnings are off: this queue only settles records from before the switch-off."}</p></div>
      {serviceRefundsError ? <p className="p-8 text-center text-sm text-destructive">{t("admin.couldNotLoadServiceRefunds", "Could not load service refunds:")} {serviceRefundsError}</p> : serviceRefunds.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">{t("admin.noServiceRefundsOwed", "No service refunds owed.")}</p> : <div className="divide-y divide-border/60">{serviceRefunds.map((r) => <div key={`${r.kind}-${r.id}`} className="flex flex-wrap items-center gap-3 px-5 py-4 text-sm">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{r.currency} {Number(r.amount).toFixed(2)} · {adminLabel(r.provider)} · {r.reason === "duplicate_payment" ? t("admin.duplicatePayment", "Duplicate payment") : t("admin.cancelledPaidCommission", "Cancelled paid commission")}</p>
          <p className="truncate text-xs text-muted-foreground">{t("admin.buyer", "Buyer")} {r.buyerId ? <button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: r.buyerId })}>#{r.buyerId}</button> : "#?"}  {t("admin.creator", "· Creator")} <button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: r.creatorId })}>#{r.creatorId}</button> · {r.txRef ?? "no tx ref"} · <Timestamp value={r.createdAt} mode="date" /></p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void markServiceRefundPaid(r)}>{t("admin.markRefundPaid", "Mark refund paid")}</Button>
      </div>)}</div>}
    </section>}
    {showWithdrawals && <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
      <div className="border-b border-border/70 px-4 py-3 sm:px-5"><h2 className="text-sm font-semibold">{t("admin.creatorWithdrawalRequests", "Creator withdrawal requests")}</h2><p className="text-xs text-muted-foreground">{t("admin.manualPayoutApprovePayOutOf", "Manual payout: approve, pay out-of-band using the payout details, then mark paid.")}{!creatorIncomeEnabled && " Creator earnings are off: this queue only settles records from before the switch-off."}</p></div>
      {withdrawalsError ? <p className="p-8 text-center text-sm text-destructive">{t("admin.couldNotLoadWithdrawalRequests", "Could not load withdrawal requests:")} {withdrawalsError}</p> : withdrawals.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">{t("admin.noWithdrawalRequests", "No withdrawal requests.")}</p> : <div className="divide-y divide-border/60">{withdrawals.map((w) => <div key={w.id} className="flex flex-wrap items-center gap-3 px-5 py-4 text-sm">
        <div className="min-w-0 flex-1">
          <p className="font-medium">#{w.id} · {w.currency} {Number(w.amount).toFixed(2)} · {adminLabel(w.method)}</p>
          <p className="truncate text-xs text-muted-foreground"><button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: w.creatorId })}>{w.creatorDisplayName || (w.creatorUsername ? `@${w.creatorUsername}` : t("admin.creator2", "Creator #{{v1}}", { v1: w.creatorId }))}</button> · {w.payoutDetails} · <Timestamp value={w.createdAt} mode="date" /></p>
        </div>
        <Badge variant="outline" className="text-[10px]">{adminLabel(w.status)}</Badge>
        {w.status === "pending" && <><Button size="sm" variant="outline" onClick={() => void actWithdraw(w.id, "approved")}>{t("ui.approve", "Approve")}</Button><Button size="sm" variant="outline" onClick={() => void actWithdraw(w.id, "rejected")}>{t("ui.reject", "Reject")}</Button></>}
        {w.status === "approved" && <><Button size="sm" onClick={() => void actWithdraw(w.id, "paid")}>{t("admin.markPaid", "Mark paid")}</Button><Button size="sm" variant="outline" onClick={() => void actWithdraw(w.id, "rejected")}>{t("ui.reject", "Reject")}</Button></>}
      </div>)}</div>}
    </section>}
    <AdminInspectDrawer target={inspectTarget} onClose={() => setInspectTarget(null)} onChanged={() => void load()} token={token} toast={toast} currentUser={currentUser} />
  </>;
}