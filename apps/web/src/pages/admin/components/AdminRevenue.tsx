import { useEffect, useState } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { Check, Eye, RefreshCw, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { Link } from "wouter";
import { safeHtml } from "@/lib/sanitize";
import { mediaUrl } from "@/lib/api";
import { AdminOverviewStats } from "./AdminOverviewStats";

export default function AdminRevenue({ token, toast }: AdminProps) {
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
  const [previewPost, setPreviewPost] = useState<any | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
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
    catch (err) { toast({ title: "Could not load boost requests", description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [fetchAdmin]);
  const act = async (id: number, action: "approve" | "reject" | "revoke") => {
    if (!window.confirm(action === "approve"
      ? `Approve boost #${id}? It goes live immediately and starts using its paid window.`
      : `${action === "revoke" ? "Revoke" : "Reject"} boost #${id}? ${action === "revoke" ? "It stops delivering now and" : "It will not run and"} a pro-rata refund credit is recorded for any unused paid time.`)) return;
    try { await fetchAdmin(`/api/boost/${id}/${action}`, { method: "POST", body: JSON.stringify({}) }); toast({ title: `Boost ${action === "approve" ? "approved" : action === "revoke" ? "revoked" : "rejected"}` }); await load(); }
    catch (err) { toast({ title: `Could not ${action} boost`, description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }); }
  };
  const openPostPreview = async (postId: number) => {
    setPreviewLoading(true);
    setPreviewPost({ id: postId });
    try {
      setPreviewPost(await fetchAdmin(`/api/admin/posts/${postId}`));
    } catch (err) {
      setPreviewPost(null);
      toast({ title: "Could not load post", description: err instanceof Error ? err.message : "Request failed", variant: "destructive" });
    } finally {
      setPreviewLoading(false);
    }
  };
  const previewAttachments = (() => {
    const raw = previewPost?.attachments;
    if (Array.isArray(raw)) return raw;
    if (typeof raw === "string") {
      try { const parsed = JSON.parse(raw); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
    }
    return [];
  })();
  const rejectAd = async (ad: any) => {
    const note = window.prompt(`Reject ad #${ad.id} "${ad.headline}"? A pro-rata refund credit for the unused campaign will be recorded. Admin note (optional):`, "");
    if (note === null) return;
    try {
      const result = await fetchAdmin(`/api/ads/${ad.id}/reject`, { method: "POST", body: JSON.stringify({ adminNote: note || undefined }) });
      toast({ title: "Ad rejected", description: result?.refundCreditCents > 0 ? `Refund credit owed: $${(result.refundCreditCents / 100).toFixed(2)}` : "No refund credit owed." });
      await load();
    } catch (err) { toast({ title: "Could not reject ad", description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }); }
  };
  const markBoostRefundPaid = async (boost: any) => {
    if (!window.confirm(`Mark the $${(boost.refundCreditCents / 100).toFixed(2)} refund credit for boost #${boost.id} as paid out? Only do this after the money has actually been sent — this closes the credit and notifies the buyer.`)) return;
    try { await fetchAdmin(`/api/boost/${boost.id}/refund`, { method: "PATCH", body: JSON.stringify({}) }); toast({ title: "Boost refund marked paid" }); await load(); }
    catch (err) { toast({ title: "Could not mark refund paid", description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }); }
  };
  const markAdRefundPaid = async (ad: any) => {
    if (!window.confirm(`Mark the $${(ad.refundCreditCents / 100).toFixed(2)} refund credit for ad #${ad.id} as paid out? Only do this after the money has actually been sent — this closes the credit and notifies the advertiser.`)) return;
    try { await fetchAdmin(`/api/ads/${ad.id}/refund`, { method: "PATCH", body: JSON.stringify({}) }); await load(); }
    catch (err) { toast({ title: "Could not mark refund paid", description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }); }
  };
  const markServiceRefundPaid = async (refund: any) => {
    if (!window.confirm(`Mark the ${refund.currency} ${Number(refund.amount).toFixed(2)} service refund (${refund.provider}) as paid out? Only do this after refunding in the ${refund.provider === "stripe" ? "Stripe" : "Flutterwave"} dashboard — this closes the credit and notifies the buyer.`)) return;
    try { await fetchAdmin(`/api/payments/earnings/refunds/${refund.kind}/${refund.id}`, { method: "PATCH", body: JSON.stringify({}) }); toast({ title: "Service refund marked paid" }); await load(); }
    catch (err) { toast({ title: "Could not mark refund paid", description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }); }
  };
  const actWithdraw = async (id: number, action: "approved" | "paid" | "rejected") => {
    if (!window.confirm(action === "paid"
      ? `Mark withdrawal #${id} as paid? Only do this after the money has actually been sent to the creator.`
      : action === "rejected"
        ? `Reject withdrawal #${id}? The reserved amount returns to the creator's withdrawable balance.`
        : `Approve withdrawal #${id}? It stays reserved until you pay it out-of-band and mark it paid.`)) return;
    try {
      await fetchAdmin(`/api/payments/earnings/withdrawals/${id}`, { method: "PATCH", body: JSON.stringify({ action }) });
      toast({ title: `Withdrawal ${action}` });
      await load();
    } catch (err) { toast({ title: `Could not ${action} withdrawal`, description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }); }
  };
  const pendingBoosts = boostTotals?.pendingCount ?? boosts.filter(boost => boost.status === "pending").length;
  const approvedBoosts = boostTotals?.activeCount ?? 0;
  const paidCents = boostTotals?.paidCents ?? 0;

  return <>
    <AdminOverviewStats items={[
      { label: "Boost requests", value: boostTotals?.totalCount ?? boosts.length, detail: `All records · ${boosts.length} shown below` },
      { label: "Awaiting review", value: pendingBoosts, detail: "Pending decision (unpaid checkouts excluded)" },
      { label: "Live boosts", value: approvedBoosts, detail: "Approved and inside their window now" },
      { label: "Boost payments received", value: `$${(paidCents / 100).toFixed(2)}`, detail: "Gross paid, all boosts" },
      { label: "Boost refund credits owed", value: `$${(((boostTotals?.refundOwedCents) || 0) / 100).toFixed(2)}`, detail: `$${(((boostTotals?.refundPaidCents) || 0) / 100).toFixed(2)} already paid out` },
      { label: "Ad revenue (paid campaigns)", value: `$${(((adTotals?.paidCents) || 0) / 100).toFixed(2)}`, detail: `${adTotals?.activeCount ?? 0} active · ${adTotals?.suspendedCount ?? 0} suspended` },
      { label: "Ad refund credits owed", value: `$${(((adTotals?.refundOwedCents) || 0) / 100).toFixed(2)}` },
      { label: "Workspace service refunds owed", value: Object.keys(serviceRefundTotals).length ? Object.entries(serviceRefundTotals).map(([cur, cents]) => `${cur} ${(Number(cents) / 100).toFixed(2)}`).join(" · ") : "0", detail: `${serviceRefunds.length} owed · Flutterwave + Stripe` },
    ]} />
    <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
    <div className="flex items-center justify-between border-b border-border/70 px-5 py-4"><h2 className="text-sm font-semibold">Boost requests</h2><button onClick={() => void load()} title="Refresh" className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"><RefreshCw className="h-4 w-4" /></button></div>
    {loading ? <p className="p-8 text-sm text-muted-foreground">Loading requests...</p> : boosts.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">No boost requests.</p> : <div className="divide-y divide-border/60">{boosts.map((b) => <div key={b.id} className="px-5 py-4 text-sm">
      <div className="flex items-start justify-between gap-3"><Link href={b.postId ? `/post/${b.postId}` : b.authorUsername ? `/profile/${encodeURIComponent(b.authorUsername)}` : "/admin"} target={b.postId || b.authorUsername ? "_blank" : undefined} rel={b.postId || b.authorUsername ? "noreferrer" : undefined} className="min-w-0 hover:underline"><div className="flex flex-wrap items-center gap-2"><p className="font-medium">#{b.id} · {b.plan}</p><Badge variant={b.status === "pending" ? "secondary" : "outline"} className="text-[10px] capitalize">{b.status}</Badge></div><p className="mt-1 truncate text-muted-foreground">{b.postTitle ?? "Post unavailable"} · {b.authorDisplayName ?? b.authorUsername ?? "Creator unavailable"}</p><p className="mt-1 text-xs text-muted-foreground">{b.paidAmountCents != null ? `$${(b.paidAmountCents / 100).toFixed(2)} paid${b.provider ? ` via ${b.provider}` : ""}` : "Payment pending"} · <Timestamp value={b.createdAt} mode="date" /></p></Link>
      <div className="flex shrink-0 items-center gap-1">
        {b.postId && <button type="button" onClick={() => void openPostPreview(b.postId)} title="Preview post" aria-label={`Preview post ${b.postId}`} className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"><Eye className="h-4 w-4" /></button>}
        {b.status === "pending" && <><button onClick={() => void act(b.id, "approve")} title="Approve" className="rounded-lg p-2 text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400"><Check className="h-4 w-4" /></button><button onClick={() => void act(b.id, "reject")} title="Reject" className="rounded-lg p-2 text-destructive hover:bg-destructive/10"><X className="h-4 w-4" /></button></>}
      </div>
      {(b.status === "approved" || b.status === "paused") && <button onClick={() => void act(b.id, "revoke")} className="text-xs text-destructive hover:underline">Revoke</button>}
      {b.refundStatus === "credit_owed" && b.refundCreditCents > 0 && <span className="text-xs text-amber-600 dark:text-amber-400">Refund credit ${(b.refundCreditCents / 100).toFixed(2)} owed <button onClick={() => void markBoostRefundPaid(b)} className="text-emerald-600 hover:underline dark:text-emerald-400">Mark refund paid</button></span>}
      {b.refundStatus === "refunded" && b.refundCreditCents > 0 && <span className="text-xs text-muted-foreground">Refund credit ${(b.refundCreditCents / 100).toFixed(2)} paid</span>}</div>
    </div>)}</div>}
    </section>
    <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
      <div className="flex items-center justify-between border-b border-border/70 px-5 py-4"><h2 className="text-sm font-semibold">Ad campaigns (Create Ad)</h2><button onClick={() => void load()} title="Refresh" className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"><RefreshCw className="h-4 w-4" /></button></div>
      {loading ? <p className="p-8 text-sm text-muted-foreground">Loading ad campaigns...</p> : ads.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">No ad campaigns.</p> : <div className="divide-y divide-border/60">{ads.map((ad) => <div key={ad.id} className="px-5 py-4 text-sm">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2"><p className="font-medium">#{ad.id} · {ad.headline}</p><Badge variant={ad.status === "active" ? "default" : "secondary"} className="text-[10px] capitalize">{ad.status.replace("_", " ")}</Badge></div>
            <p className="mt-1 truncate text-muted-foreground">{ad.body}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {ad.advertiserDisplayName ?? ad.advertiserUsername} · ${(ad.budgetCents / 100).toFixed(2)} budget
              {ad.paidAmountCents != null ? ` · $${(ad.paidAmountCents / 100).toFixed(2)} paid via ${ad.paymentGateway ?? "gateway"}` : " · unpaid"}
              {" "}· {ad.impressions.toLocaleString()}/{ad.impressionCap.toLocaleString()} impressions · {ad.clicks.toLocaleString()} clicks
              {ad.endsAt ? ` · ends ${new Date(ad.endsAt).toLocaleDateString()}` : ""}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Targeting: {ad.targeting?.countries?.length ? ad.targeting.countries.join(", ").toUpperCase() : "all countries"}
              {" "}· {ad.targeting?.topics?.length ? ad.targeting.topics.join(", ") : "all topics"}
              {" "}· {ad.targeting?.audience ?? "everyone"}
              {" "}· <a href={ad.destinationUrl} target="_blank" rel="noopener noreferrer" className="underline">{ad.destinationUrl}</a>
            </p>
            {ad.refundCreditCents > 0 && <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">Refund credit ${(ad.refundCreditCents / 100).toFixed(2)} — {ad.refundStatus === "refunded" ? "paid" : "owed"}</p>}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            {["pending_payment", "active", "paused", "suspended"].includes(ad.status) && <button onClick={() => void rejectAd(ad)} className="text-xs text-destructive hover:underline">Reject / revoke</button>}
            {ad.refundStatus === "credit_owed" && ad.refundCreditCents > 0 && <button onClick={() => void markAdRefundPaid(ad)} className="text-xs text-emerald-600 hover:underline dark:text-emerald-400">Mark refund paid</button>}
          </div>
        </div>
      </div>)}</div>}
    </section>
    <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
      <div className="border-b border-border/70 px-5 py-4"><h2 className="text-sm font-semibold">Workspace service refunds owed</h2><p className="text-xs text-muted-foreground">Cancelled paid commissions and duplicate payments, Flutterwave and Stripe. Refund in the provider dashboard first, then mark paid — there is no automated gateway refund.</p></div>
      {serviceRefundsError ? <p className="p-8 text-center text-sm text-destructive">Could not load service refunds: {serviceRefundsError}</p> : serviceRefunds.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">No service refunds owed.</p> : <div className="divide-y divide-border/60">{serviceRefunds.map((r) => <div key={`${r.kind}-${r.id}`} className="flex flex-wrap items-center gap-3 px-5 py-4 text-sm">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{r.currency} {Number(r.amount).toFixed(2)} · {r.provider} · {r.reason === "duplicate_payment" ? "duplicate payment" : "cancelled paid commission"}</p>
          <p className="truncate text-xs text-muted-foreground">Buyer #{r.buyerId ?? "?"} · Creator #{r.creatorId} · {r.txRef ?? "no tx ref"} · <Timestamp value={r.createdAt} mode="date" /></p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void markServiceRefundPaid(r)}>Mark refund paid</Button>
      </div>)}</div>}
    </section>
    <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
      <div className="border-b border-border/70 px-5 py-4"><h2 className="text-sm font-semibold">Creator withdrawal requests</h2><p className="text-xs text-muted-foreground">Manual payout: approve, pay out-of-band using the payout details, then mark paid.</p></div>
      {withdrawalsError ? <p className="p-8 text-center text-sm text-destructive">Could not load withdrawal requests: {withdrawalsError}</p> : withdrawals.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">No withdrawal requests.</p> : <div className="divide-y divide-border/60">{withdrawals.map((w) => <div key={w.id} className="flex flex-wrap items-center gap-3 px-5 py-4 text-sm">
        <div className="min-w-0 flex-1">
          <p className="font-medium">#{w.id} · {w.currency} {Number(w.amount).toFixed(2)} · {w.method}</p>
          <p className="truncate text-xs text-muted-foreground">{w.creatorDisplayName || (w.creatorUsername ? `@${w.creatorUsername}` : `Creator #${w.creatorId}`)} · {w.payoutDetails} · <Timestamp value={w.createdAt} mode="date" /></p>
        </div>
        <Badge variant="outline" className="text-[10px] capitalize">{w.status}</Badge>
        {w.status === "pending" && <><Button size="sm" variant="outline" onClick={() => void actWithdraw(w.id, "approved")}>Approve</Button><Button size="sm" variant="outline" onClick={() => void actWithdraw(w.id, "rejected")}>Reject</Button></>}
        {w.status === "approved" && <><Button size="sm" onClick={() => void actWithdraw(w.id, "paid")}>Mark paid</Button><Button size="sm" variant="outline" onClick={() => void actWithdraw(w.id, "rejected")}>Reject</Button></>}
      </div>)}</div>}
    </section>
    <Dialog open={!!previewPost} onOpenChange={(open) => { if (!open) setPreviewPost(null); }}>
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{previewPost?.title || `Post #${previewPost?.id ?? ""}`}</DialogTitle>
          <DialogDescription>
            {previewPost?.authorDisplayName || previewPost?.authorUsername || "Post preview"}
            {previewPost?.authorUsername ? ` · @${previewPost.authorUsername}` : ""}
          </DialogDescription>
        </DialogHeader>
        {previewLoading ? <p className="py-8 text-sm text-muted-foreground">Loading post…</p> : previewPost && (
          <div className="space-y-4">
            {previewPost.imageUrl && <img src={mediaUrl(previewPost.imageUrl)} alt="Post media" className="max-h-80 w-full rounded-lg object-contain bg-muted" />}
            {previewPost.excerpt && <p className="text-sm font-medium text-muted-foreground">{previewPost.excerpt}</p>}
            <div className="prose prose-sm dark:prose-invert max-w-none" dangerouslySetInnerHTML={{ __html: safeHtml(previewPost.content || "") }} />
            {previewAttachments.length > 0 && <div className="flex flex-wrap gap-2 border-t border-border pt-4">{previewAttachments.map((attachment: { url?: string; filename?: string; mimeType?: string }, index: number) => <a key={`${attachment.url}-${index}`} href={attachment.url ? mediaUrl(attachment.url) : undefined} target="_blank" rel="noreferrer" className="rounded-md border border-border px-3 py-2 text-sm hover:bg-muted">{attachment.filename || attachment.mimeType || `Attachment ${index + 1}`}</a>)}</div>}
          </div>
        )}
        <DialogFooter>
          {previewPost?.isPublished && <Button asChild variant="outline"><Link href={`/post/${previewPost.id}`} target="_blank" rel="noreferrer">Open post page</Link></Button>}
          <Button variant="outline" onClick={() => setPreviewPost(null)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}