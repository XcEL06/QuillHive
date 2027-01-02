import { useCallback, useEffect, useMemo, useState } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { Check, Eye, RefreshCw, Search, Star, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { AdminOverviewStats } from "./AdminOverviewStats";
import { adminLabel } from "./adminLabels";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import AdminActionMenu from "./AdminActionMenu";
import { useT } from "@/lib/i18n";

interface Opportunity {
  id: number;
  title: string;
  description: string;
  type: string;
  authorId: number;
  isActive: boolean;
  isApproved: boolean;
  moderationStatus: string;
  isFeatured: boolean;
  createdAt: string;
  expiresAt?: string | null;
  skills?: string;
  compensation?: string | null;
  feeDetails?: string | null;
  remote?: boolean;
  location?: string | null;
  budget?: number | null;
  budgetMin?: number | null;
  budgetMax?: number | null;
  budgetCurrency?: string | null;
  budgetPeriod?: string | null;
  companyName?: string | null;
  applyUrl?: string | null;
  applyEmail?: string | null;
  featuredUntil?: string | null;
  viewCount?: number;
  clickCount?: number;
  category?: string | null;
}

export default function AdminOpportunities({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "closed">("all");
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  const [loading, setLoading] = useState(true);
  const [actingId, setActingId] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAdmin("/api/admin/jobs");
      setOpportunities(Array.isArray(data.jobs) ? data.jobs : []);
    } catch (error) {
      toast({ title: t("admin.couldNotLoadOpportunities", "Could not load opportunities"), description: error instanceof Error ? error.message : "Request failed", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, [fetchAdmin, toast]);

  useEffect(() => { void refresh(); }, [refresh]);

  const updateOpportunity = async (opportunity: Opportunity, action: "approve" | "reject" | "feature") => {
    const consequence = action === "approve"
      ? t("admin.approveItBecomesPubliclyListedAnd", "Approve \"{{v1}}\"? It becomes publicly listed and open for applications.", { v1: opportunity.title })
      : action === "reject"
        ? t("admin.rejectItIsRemovedFromPublic", "Reject \"{{v1}}\"? It is removed from public listing and cannot receive applications.", { v1: opportunity.title })
        : t("admin.featureItIsSurfacedAheadOf", "Feature \"{{v1}}\"? It is surfaced ahead of unfeatured opportunities.", { v1: opportunity.title });
    if (!window.confirm(consequence)) return;
    setActingId(opportunity.id);
    try {
      const result = await fetchAdmin(`/api/admin/jobs/${opportunity.id}/${action}`, { method: "PATCH", body: JSON.stringify({}) });
      setOpportunities(current => current.map(item => item.id !== opportunity.id ? item : {
        ...item,
        ...(action === "approve" ? { isApproved: true, isActive: true, moderationStatus: "published" } : {}),
        ...(action === "reject" ? { isActive: false, isApproved: false, moderationStatus: "rejected" } : {}),
        ...(action === "feature" ? { isFeatured: true, featuredUntil: result.featuredUntil } : {}),
      }));
      toast({ title: action === "feature" ? "Opportunity featured" : action === "approve" ? "Opportunity approved" : "Opportunity rejected" });
    } catch (error) {
      toast({ title: t("admin.couldNotOpportunity", "Could not {{v1}} opportunity", { v1: action }), description: error instanceof Error ? error.message : "Request failed", variant: "destructive" });
    } finally {
      setActingId(null);
    }
  };

  const pendingCount = opportunities.filter(item => item.moderationStatus === "under_review" || (!item.isApproved && item.moderationStatus !== "rejected")).length;
  const isClosed = (item: Opportunity) => item.moderationStatus !== "rejected" && (!item.isActive || Boolean(item.expiresAt && new Date(item.expiresAt).getTime() <= Date.now()));
  const activeCount = opportunities.filter(item => item.isActive && item.isApproved && !isClosed(item)).length;
  const closedCount = opportunities.filter(isClosed).length;
  const featuredCount = opportunities.filter(item => item.isFeatured).length;
  const filtered = useMemo(() => opportunities.filter(item =>
    `${item.id} ${item.title} ${item.type} ${item.description}`.toLowerCase().includes(search.trim().toLowerCase()) &&
    (statusFilter === "all" || (statusFilter === "closed" ? isClosed(item) : !isClosed(item)))
  ), [opportunities, search, statusFilter]);

  return (
    <div className="space-y-5">
      <AdminOverviewStats items={[
        { label: t("admin.recentOpportunities", "Recent opportunities"), value: opportunities.length, detail: "Latest records returned by admin API" },
        { label: t("admin.pendingReview", "Pending review"), value: pendingCount, detail: "Unapproved or under review" },
        { label: t("admin.activeListings", "Active listings"), value: activeCount, detail: "Approved and available" },
        { label: t("admin.closedListings", "Closed listings"), value: closedCount },
        { label: t("admin.featuredListings", "Featured listings"), value: featuredCount, detail: "Currently marked featured" },
      ]} />
      <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 p-4 sm:px-5">
          <div><h2 className="font-semibold">{t("admin.opportunityModeration", "Opportunity moderation")}</h2><p className="mt-1 text-xs text-muted-foreground">{t("admin.openAnyListingToInspectIt", "Open any listing to inspect it here in Admin, then approve, reject, or feature it.")}</p></div>
          <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={loading}><RefreshCw className="me-2 h-4 w-4" />{t("ui.refresh", "Refresh")}</Button>
        </header>
        <div className="border-b border-border/70 p-4 sm:px-5">
          <div className="flex flex-wrap items-center gap-3"><div className="relative w-full max-w-md"><Search className="pointer-events-none absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" /><Input value={search} onChange={event => setSearch(event.target.value)} placeholder={t("admin.searchTitleTypeDescriptionOrID", "Search title, type, description, or ID")} className="ps-9" /></div><label className="flex items-center gap-2 text-sm"><span className="text-muted-foreground">{t("footer.status", "Status")}</span><select value={statusFilter} onChange={event => setStatusFilter(event.target.value as typeof statusFilter)} className="h-9 rounded-md border border-input bg-background px-3 text-sm"><option value="all">{t("admin.allOpportunities", "All opportunities")}</option><option value="open">{t("groups.open", "Open")}</option><option value="closed">{t("ui.closed", "Closed")}</option></select></label></div>
          <p className="mt-2 text-xs text-muted-foreground">{filtered.length}  {t("admin.matchingOpportunitiesLatest200Records", "matching opportunities · latest 200 records")}</p>
        </div>
        {loading ? <p className="p-8 text-center text-sm text-muted-foreground">{t("admin.loadingOpportunities", "Loading opportunities…")}</p> : filtered.length === 0 ? <p className="p-12 text-center text-sm text-muted-foreground">{t("admin.noOpportunitiesMatchThisSearch", "No opportunities match this search.")}</p> : (
          <div className="divide-y divide-border/60">
            {filtered.map(opportunity => (
              <article key={opportunity.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => setInspectTarget({ kind: "opportunity", id: opportunity.id, snapshot: opportunity })} aria-label={t("admin.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: opportunity.title })} className="text-start font-medium hover:underline">{opportunity.title}</button>
                    <Badge variant="outline">{adminLabel(opportunity.type)}</Badge>
                    <Badge variant={opportunity.isApproved ? "secondary" : "destructive"}>{adminLabel(opportunity.moderationStatus || (opportunity.isApproved ? "approved" : "pending"))}</Badge>
                    {isClosed(opportunity) && <Badge variant="outline">{t("ui.closed", "Closed")}</Badge>}
                    {opportunity.isFeatured && <Badge variant="outline" className="gap-1"><Star className="h-3 w-3" />{t("levels.featured", "Featured")}</Badge>}
                  </div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{opportunity.description}</p>
                  <p className="mt-1 text-xs text-muted-foreground">#{opportunity.id}  {t("admin.creator", "· Creator")} <button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: opportunity.authorId })}>#{opportunity.authorId}</button> · <Timestamp value={opportunity.createdAt} mode="date" /></p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Button size="sm" variant="outline" className="h-8 px-2.5 text-xs" onClick={() => setInspectTarget({ kind: "opportunity", id: opportunity.id, snapshot: opportunity })} aria-label={t("admin.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: opportunity.title })} title={t("admin.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: opportunity.title })}><Eye className="me-1 h-3.5 w-3.5" aria-hidden="true" />{t("admin.inspect", "Inspect")}</Button>
                  {!opportunity.isApproved && <Button size="sm" className="h-8 px-2.5 text-xs" disabled={actingId === opportunity.id} aria-label={`${t("ui.approve", "Approve")}: ${opportunity.title}`} title={`${t("ui.approve", "Approve")}: ${opportunity.title}`} onClick={() => void updateOpportunity(opportunity, "approve")}><Check className="me-1 h-3.5 w-3.5" aria-hidden="true" />{t("ui.approve", "Approve")}</Button>}
                  <AdminActionMenu subject={opportunity.title} actions={[
                    ...(!opportunity.isFeatured && opportunity.isApproved ? [{ key: "feature", label: t("admin.feature", "Feature"), icon: Star, disabled: actingId === opportunity.id, onSelect: () => void updateOpportunity(opportunity, "feature") }] : []),
                    ...((opportunity.isApproved || opportunity.isActive) ? [{ key: "reject", label: t("ui.reject", "Reject"), icon: X, destructive: true, separatorBefore: !opportunity.isFeatured && opportunity.isApproved, disabled: actingId === opportunity.id, onSelect: () => void updateOpportunity(opportunity, "reject") }] : []),
                  ]} />
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
      <AdminInspectDrawer target={inspectTarget} onClose={() => setInspectTarget(null)} token={token} toast={toast} currentUser={currentUser} />
    </div>
  );
}
