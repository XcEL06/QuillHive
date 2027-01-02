import { useEffect, useState } from "react";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Eye, EyeOff, FileSearch, Search, Trash2, TrendingDown, TrendingUp, Zap } from "lucide-react";
import { AdminOverviewStats } from "./AdminOverviewStats";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import { adminLabel, postStatusLabel } from "./adminLabels";
import { useT } from "@/lib/i18n";

export default function AdminContent({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [posts, setPosts] = useState<any[]>([]);
  const [totalPosts, setTotalPosts] = useState(0);
  const [totalPostMatches, setTotalPostMatches] = useState(0);
  const [postPage, setPostPage] = useState(1);
  const [reports, setReports] = useState<any[]>([]);
  const [totalReports, setTotalReports] = useState(0);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<PostStatusFilter>("all");
  const [showDeletedPosts, setShowDeletedPosts] = useState(false);
  const [boostPost, setBoostPost] = useState<any | null>(null);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [pendingDelete, setPendingDelete] = useState<{ type: "post"; id: number; label: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [plan, setPlan] = useState<"starter" | "growth" | "spotlight">("starter");
  const [reason, setReason] = useState("");
  const [granting, setGranting] = useState(false);
  const canModerateContent = currentUser.role === "admin" || currentUser.role === "super_admin";
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ page: String(postPage), limit: "50" });
    const query = search.trim();
    if (query) params.set("q", query);
    if (showDeletedPosts) params.set("includeDeleted", "true");
    void fetchAdmin(`/api/admin/posts?${params}`)
      .then((result) => {
        if (!active) return;
        const nextPosts = result.posts ?? result;
        setPosts(nextPosts);
        setTotalPostMatches(Number(result.total ?? nextPosts.length));
        if (!query) setTotalPosts(Number(result.total ?? nextPosts.length));
      })
      .catch((err) => {
        if (active) toast({ title: t("ui.couldNotLoadContent", "Could not load content"), description: err.message, variant: "destructive" });
      });
    return () => { active = false; };
  }, [fetchAdmin, toast, showDeletedPosts, search, postPage, refreshKey]);
  useEffect(() => {
    let active = true;
    void fetchAdmin("/api/admin/reports?limit=100")
      .then((result) => {
        if (!active) return;
        setReports(result.reports ?? result);
        setTotalReports(Number(result.total ?? result.reports?.length ?? 0));
      })
      .catch((err) => {
        if (active) toast({ title: t("ui.couldNotLoadReports", "Could not load reports"), description: err.message, variant: "destructive" });
      });
    return () => { active = false; };
  }, [fetchAdmin, toast]);
  const grantBoost = async () => {
    if (!boostPost) return;
    setGranting(true);
    try {
      await fetchAdmin(`/api/admin/posts/${boostPost.id}/grant-boost`, { method: "POST", body: JSON.stringify({ plan, reason: reason.trim() || undefined }) });
      toast({ title: t("ui.boostGranted", "Boost granted"), description: t("admin.nowHasAFreeEditorialBoost", "{{v1}} now has a free editorial boost.", { v1: boostPost.title || "Post" }) });
      setBoostPost(null);
      setReason("");
    } catch (err: any) {
      toast({ title: t("ui.couldNotGrantBoost", "Could not grant boost"), description: err.message, variant: "destructive" });
    } finally {
      setGranting(false);
    }
  };
  const moderatePost = async (post: any, changes: { hidden?: boolean; distributionLimited?: boolean }) => {
    try {
      const updatedPost = await fetchAdmin(`/api/admin/posts/${post.id}/moderation`, {
        method: "PATCH",
        body: JSON.stringify(changes),
      });
      setPosts((current) => current.map((item) => item.id === post.id ? { ...item, ...updatedPost } : item));
      toast({
        title: changes.hidden === true ? "Post hidden"
          : changes.hidden === false ? "Post unhidden"
            : changes.distributionLimited ? "Distribution limited"
              : "Distribution restored",
        description: t("admin.moderationStateUpdated", "{{v1}} moderation state updated.", { v1: post.title || `${post.type || "Post"} #${post.id}` }),
      });
    } catch (err) {
      toast({ title: t("ui.couldNotUpdateModeration", "Could not update moderation"), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" });
    }
  };
  const confirmPermanentDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await fetchAdmin(`/api/admin/posts/${pendingDelete.id}`, { method: "DELETE" });
      setPosts((current) => current.filter((post) => post.id !== pendingDelete.id));
      setTotalPosts((current) => Math.max(0, current - 1));
      setTotalPostMatches((current) => Math.max(0, current - 1));
      toast({ title: t("ui.contentPermanentlyDeleted", "Content permanently deleted"), description: pendingDelete.label });
      setPendingDelete(null);
    } catch (err) {
      toast({ title: t("ui.couldNotDeleteContent", "Could not delete content"), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" });
    } finally {
      setDeleting(false);
    }
  };
  const openPostPreview = (post: any) => setInspectTarget({ kind: "post", id: post.id });
  const moderateReportTarget = async (report: any, kind: "warn" | "strike") => {
    const targetUserId = report.targetType === "user" ? report.targetId
      : report.targetType === "message" ? report.target?.senderId
      : report.target?.authorId;
    if (!targetUserId) return;
    const reason = window.prompt(t("admin.theAuthorOfThisReportedReason", "{{v1}} the author of this reported {{v2}}? {{v3}} Reason:", { v1: kind === "warn" ? "Warn" : "Strike", v2: adminLabel(report.targetType).toLowerCase(), v3: kind === "warn" ? "They are notified and a severity 1 strike is recorded." : "A severity 3 strike is recorded and they can appeal." }), report.reason || "");
    if (!reason || reason.trim().length < 5) return;
    try {
      await fetchAdmin(kind === "warn" ? `/api/admin/users/${targetUserId}/warn` : `/api/admin/users/${targetUserId}/strikes`, {
        method: "POST",
        body: JSON.stringify(kind === "warn" ? { reason: reason.trim(), reportId: report.id } : { reason: reason.trim(), severity: 3 }),
      });
      toast({ title: kind === "warn" ? "Warning issued" : "Strike issued" });
    } catch (err) {
      toast({ title: t("admin.couldNotIssue", "Could not issue {{v1}}", { v1: kind }), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" });
    }
  };
  const reviewReport = async (report: any, action: "resolve" | "dismiss") => {
    if (!window.confirm(action === "resolve"
      ? t("ui.resolveReportItLeavesThePending", "Resolve report #{{v1}}? It leaves the pending queue as actioned. The reported content itself is not changed by resolving.", { v1: report.id })
      : t("ui.dismissReportItLeavesThePending", "Dismiss report #{{v1}}? It leaves the pending queue with no action taken on the reported {{v2}}.", { v1: report.id, v2: adminLabel(report.targetType).toLowerCase() }))) return;
    try {
      await fetchAdmin(`/api/admin/reports/${report.id}/${action}`, { method: "PATCH", body: JSON.stringify({}) });
      setReports((current) => current.map((item) => item.id === report.id
        ? { ...item, status: action === "resolve" ? "resolved" : "dismissed" } : item));
      toast({ title: action === "resolve" ? "Report resolved" : "Report dismissed" });
    } catch (err) {
      toast({ title: t("admin.couldNotReport", "Could not {{v1}} report", { v1: action }), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" });
    }
  };
  const needle = search.trim().toLowerCase();
  const canGrantBoost = currentUser.role === "admin" || currentUser.role === "super_admin";
  const pendingReports = reports.filter((report) => report.status === "pending").length;
  const publishedPosts = posts.filter((post) => post.isPublished && !post.isDeleted).length;
  // Search runs on the server (q param); the status filter narrows the
  // page already loaded, so its counts are labelled "on this page".
  const visiblePosts = posts.filter((post) =>
    `${post.id} ${post.type} ${post.title} ${post.content} ${post.authorDisplayName} ${post.authorUsername}`.toLowerCase().includes(needle)
    && matchesPostStatusFilter(post, statusFilter));
  return <>
    <AdminOverviewStats items={[
      { label: t("ui.totalPosts", "Total posts"), value: totalPosts, detail: showDeletedPosts ? "Includes deleted posts" : "All non-deleted posts" },
      { label: t("ui.publishedPosts", "Published posts"), value: publishedPosts, detail: t("admin.amongPostsOnThisPage", "Among {{v1}} posts on this page", { v1: posts.length }) },
      { label: t("ui.pendingReports", "Pending reports"), value: pendingReports, detail: t("admin.awaitingReviewAmongLoaded", "Awaiting review among {{v1}} loaded", { v1: reports.length }) },
      { label: t("ui.totalReports", "Total reports"), value: totalReports },
    ]} />
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1 basis-56 sm:max-w-sm">
          <Search className="pointer-events-none absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <Input value={search} onChange={(event) => { setSearch(event.target.value); setPostPage(1); }} placeholder={t("ui.searchPostTextCreatorTypeOr", "Search post text, creator, type, or ID")} aria-label={t("admin.searchPosts", "Search posts")} className="ps-9" />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">{t("footer.status", "Status")}</span>
          <select
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as PostStatusFilter)}
            aria-label={t("admin.filterPostsByStatus", "Filter posts on this page by status")}
            title={t("admin.filterPostsByStatus", "Filter posts on this page by status")}
            className="h-10 rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="all">{t("admin.allStatuses", "All statuses")}</option>
            <option value="published">{t("library.publishedOn", "Published")}</option>
            <option value="draft">{t("write.draft", "Draft")}</option>
            <option value="hidden">{t("ui.hidden", "Hidden")}</option>
            <option value="limited">{t("admin.reachLimited", "Reach limited")}</option>
            <option value="archived">{t("ui.archived", "Archived")}</option>
            {showDeletedPosts && <option value="deleted">{t("ui.deleted", "Deleted")}</option>}
          </select>
        </label>
        {canModerateContent && <label className="flex items-center gap-2 text-sm"><Switch checked={showDeletedPosts} onCheckedChange={(checked) => { setShowDeletedPosts(checked); if (!checked && statusFilter === "deleted") setStatusFilter("all"); }} /><span>{t("ui.showDeletedPosts", "Show deleted posts")}</span></label>}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          <AdminPostList
            title={t("ui.posts", "Posts ({{v1}})", { v1: totalPostMatches })}
            subtitle={statusFilter === "all"
              ? t("ui.openAnyPostToInspectIt", "Open any post to inspect it inline, with moderation actions.")
              : t("admin.showingFilteredOnThisPage", "Showing {{v1}} of {{v2}} posts on this page for this status.", { v1: visiblePosts.length, v2: posts.length })}
            rows={visiblePosts}
            emptyLabel={statusFilter === "all" && !needle
              ? t("ui.nothingNeedsAttentionHere", "Nothing needs attention here.")
              : t("admin.noPostsMatchFilter", "No posts on this page match this search and status.")}
            onInspect={openPostPreview}
            onInspectAuthor={(authorId) => setInspectTarget({ kind: "user", id: authorId })}
            onBoost={canGrantBoost ? (post) => setBoostPost(post) : undefined}
            moderationEnabled={canModerateContent}
            onToggleHidden={(post) => void moderatePost(post, { hidden: !post.moderationHiddenAt })}
            onLimitDistribution={(post) => void moderatePost(post, { distributionLimited: !post.distributionLimited })}
            onDelete={(post) => setPendingDelete({ type: "post", id: post.id, label: post.title || `${post.type || "Post"} #${post.id}` })}
          />
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">{t("ui.page", "Page")} {postPage} · {totalPostMatches} {t("ui.matchingPosts", "matching posts")}</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={postPage <= 1} onClick={() => setPostPage((page) => page - 1)}>{t("common.previous", "Previous")}</Button>
              <Button variant="outline" size="sm" disabled={postPage * 50 >= totalPostMatches} onClick={() => setPostPage((page) => page + 1)}>{t("common.next", "Next")}</Button>
            </div>
          </div>
        </div>
        <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
          <div className="border-b border-border/70 px-4 py-3 sm:px-5"><h3 className="text-sm font-semibold">{t("ui.reports_974c13", "Reports (")}{reports.length})</h3><p className="text-xs text-muted-foreground">{t("ui.resolveDismissWarnOrStrikeInspect", "Resolve, dismiss, warn or strike, inspect the reported post or account inline first.")}</p></div>
          <div className="divide-y divide-border/60">
            {reports.filter((report) => `${report.reason} ${report.status}`.toLowerCase().includes(needle)).map((report) => (
              <div key={report.id} className="px-5 py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 flex-1 truncate text-sm font-medium">{report.reason || report.category || t("ui.reportedItem", "Reported item")}</p>
                  <Badge variant={report.status === "pending" ? "destructive" : "secondary"} className="text-[10px]">{adminLabel(report.status)}</Badge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {adminLabel(report.targetType)} #{report.targetId}
                  {report.reporter ? <>  {t("ui.reportedBy", "· reported by")} {report.reporter.id ? <button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: report.reporter.id })}>@{report.reporter.username}</button> : `@${report.reporter.username}`}</> : ""}
                  {report.priority ? t("ui.priority", "· {{v1}} priority", { v1: adminLabel(report.priority) }) : ""}
                </p>
                <ReportTargetPreview report={report} onPreviewPost={(postId) => openPostPreview({ id: postId })} onInspectUser={(userId) => setInspectTarget({ kind: "user", id: userId })} onInspectGroup={(groupId) => setInspectTarget({ kind: "group", id: groupId })} canInspectGroup={currentUser.role !== "moderator"} />
                {report.status === "pending" && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => void reviewReport(report, "resolve")}>{t("ui.resolve", "Resolve")}</Button>
                    <Button size="sm" variant="ghost" onClick={() => void reviewReport(report, "dismiss")}>{t("common.dismiss", "Dismiss")}</Button>
                    {(report.targetType === "user" || report.target?.authorId || report.target?.senderId) && <>
                      <Button size="sm" variant="outline" onClick={() => void moderateReportTarget(report, "warn")}>{t("ui.warnAuthor", "Warn author")}</Button>
                      <Button size="sm" variant="outline" onClick={() => void moderateReportTarget(report, "strike")}>{t("ui.strikeAuthor", "Strike author")}</Button>
                    </>}
                  </div>
                )}
              </div>
            ))}
            {reports.length === 0 && <p className="p-8 text-center text-sm text-muted-foreground">{t("ui.noReports", "No reports.")}</p>}
          </div>
        </section>
      </div>
    </div>
    <Dialog open={!!boostPost} onOpenChange={(open) => { if (!open) { setBoostPost(null); setReason(""); } }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{t("ui.grantBoost", "Grant Boost")}</DialogTitle><DialogDescription>{t("ui.giveThisPostAFreeEditorial", "Give this post a free editorial campaign. The creator will not be charged.")}</DialogDescription></DialogHeader>
        <p className="text-sm font-medium">{boostPost?.title || t("ui.untitledPost", "Untitled post")}</p>
        <label className="space-y-2 text-sm font-medium">{t("ui.plan", "Plan")}<select value={plan} onChange={(event) => setPlan(event.target.value as typeof plan)} className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"><option value="starter">{t("ui.starter2Days", "Starter · 2 days")}</option><option value="growth">{t("ui.growth7Days", "Growth · 7 days")}</option><option value="spotlight">{t("ui.spotlight15Days", "Spotlight · 15 days")}</option></select></label>
        <label className="space-y-2 text-sm font-medium">{t("strikes.reason", "Reason")} <span className="font-normal text-muted-foreground">{t("settings.optional", "(optional)")}</span><Textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} rows={3} placeholder={t("ui.whyWasThisPostSelected", "Why was this post selected?")} /></label>
        <DialogFooter><Button size="sm" variant="outline" onClick={() => setBoostPost(null)}>{t("common.cancel", "Cancel")}</Button><Button size="sm" onClick={() => void grantBoost()} disabled={granting}><Zap className="me-2 h-4 w-4" />{granting ? t("ui.granting", "Granting...") : t("ui.confirmGrant", "Confirm Grant")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <AdminInspectDrawer
      target={inspectTarget}
      onClose={() => setInspectTarget(null)}
      onChanged={() => setRefreshKey((value) => value + 1)}
      token={token}
      toast={toast}
      currentUser={currentUser}
    />
    <Dialog open={!!pendingDelete} onOpenChange={(open) => { if (!open && !deleting) setPendingDelete(null); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("ui.permanentlyDeleteThisPost", "Permanently delete this post?")}</DialogTitle>
          <DialogDescription>{t("ui.thisActionCannotBeUndoneThe", "This action cannot be undone. \"The post and its comments, reactions, and related records will be removed.\"")}</DialogDescription>
        </DialogHeader>
        <p className="break-words text-sm font-medium">{pendingDelete?.label}</p>
        <DialogFooter>
          <Button size="sm" variant="outline" disabled={deleting} onClick={() => setPendingDelete(null)}>{t("common.cancel", "Cancel")}</Button>
          <Button size="sm" variant="destructive" disabled={deleting} onClick={() => void confirmPermanentDelete()}>{deleting ? t("ui.deleting", "Deleting…") : t("ui.permanentlyDelete", "Permanently delete")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
function ReportTargetPreview({ report, onPreviewPost, onInspectUser, onInspectGroup, canInspectGroup }: { report: any; onPreviewPost: (postId: number) => void; onInspectUser: (userId: number) => void; onInspectGroup: (groupId: number) => void; canInspectGroup: boolean }) {
  const t = useT();
  const target = report.target;
  if (report.targetType === "group") {
    return <div className="mt-2 rounded-md bg-muted/30 p-3 text-xs">
      <p className="font-medium">{t("admin.reportedGroup", "Reported group #")}{report.targetId}</p>
      {canInspectGroup
        ? <button type="button" className="mt-1 font-medium text-primary hover:underline" onClick={() => onInspectGroup(report.targetId)}>{t("admin.inspectGroupInsideAdmin", "Inspect group inside Admin")}</button>
        : <p className="mt-1 text-muted-foreground">{t("admin.groupInspectionNeedsAnAdminRole", "Group inspection needs an admin role.")}</p>}
    </div>;
  }
  if (!target) {
    return <p className="mt-2 rounded-md bg-muted/30 p-3 text-xs text-muted-foreground">{t("ui.noPreviewAvailableForThis", "No preview available for this")} {adminLabel(report.targetType).toLowerCase()} {t("ui.itMayHaveBeenDeleted", "(it may have been deleted).")}</p>;
  }
  if (report.targetType === "post") {
    return <div className="mt-2 rounded-md bg-muted/30 p-3 text-xs">
      <p className="font-medium">{target.title || t("ui.post", "Post #{{v1}}", { v1: target.id })}{target.isPublished === false ? t("ui.unpublished", "· unpublished") : ""}</p>
      {target.excerpt && <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{target.excerpt}</p>}
      <button type="button" className="mt-1 font-medium text-primary hover:underline" onClick={() => onPreviewPost(target.id)}>{t("ui.viewFullEvidenceTextMediaAuthor", "View full evidence (text, media, author)")}</button>
    </div>;
  }
  if (report.targetType === "comment") {
    return <div className="mt-2 rounded-md bg-muted/30 p-3 text-xs">
      <p className="whitespace-pre-wrap break-words">{target.content}</p>
      <span className="mt-1 flex flex-wrap gap-3">
        <button type="button" className="font-medium text-primary hover:underline" onClick={() => onPreviewPost(target.postId)}>{t("ui.viewFullEvidenceInPost", "View full evidence in post")}</button>
        {target.authorId && <button type="button" className="font-medium text-primary hover:underline" onClick={() => onInspectUser(target.authorId)}>{t("admin.inspectCommentAuthor", "Inspect comment author")}</button>}
      </span>
    </div>;
  }
  if (report.targetType === "message") {
    return <div className="mt-2 rounded-md bg-muted/30 p-3 text-xs">
      <p className="font-medium">{t("ui.reportedPrivateMessage", "Reported private message")}{target.sender?.username ? t("ui.from_ffeffa", "from @{{v1}}", { v1: target.sender.username }) : ""}</p>
      <p className="mt-1 text-muted-foreground">{t("ui.privateMessageContentIsNeverShown", "Private-message content is never shown in Admin. Act on the report reason and the sender's record.")}</p>
      {target.senderId && <button type="button" className="mt-1 font-medium text-primary hover:underline" onClick={() => onInspectUser(target.senderId)}>{t("ui.inspectSender", "Inspect sender")}</button>}
    </div>;
  }
  if (report.targetType === "user") {
    return <div className="mt-2 rounded-md bg-muted/30 p-3 text-xs">
      <p className="font-medium">{target.displayName || `@${target.username}`} <span className="font-normal text-muted-foreground">@{target.username}{target.isBanned ? t("ui.currentlyBanned", "· currently banned") : ""}</span></p>
      <button type="button" className="mt-1 font-medium text-primary hover:underline" onClick={() => onInspectUser(target.id)}>{t("ui.inspectAccount", "Inspect account")}</button>
    </div>;
  }
  return null;
}

export type PostStatusFilter = "all" | "published" | "draft" | "hidden" | "limited" | "archived" | "deleted";

export function matchesPostStatusFilter(post: any, filter: PostStatusFilter): boolean {
  switch (filter) {
    case "all": return true;
    case "deleted": return Boolean(post.isDeleted);
    case "hidden": return Boolean(post.moderationHiddenAt) && !post.isDeleted;
    case "archived": return Boolean(post.isArchived) && !post.isDeleted && !post.moderationHiddenAt;
    case "limited": return Boolean(post.distributionLimited) && !post.isDeleted && !post.moderationHiddenAt && !post.isArchived;
    case "draft": return !post.isPublished && !post.isDeleted && !post.moderationHiddenAt && !post.isArchived;
    case "published": return Boolean(post.isPublished) && !post.isDeleted && !post.moderationHiddenAt && !post.isArchived && !post.distributionLimited;
  }
}

export function formatAdminPostDate(value: unknown): string | null {
  if (!value) return null;
  const date = new Date(value as string);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" }).format(date);
}

function postTitle(post: any): string {
  return post.title || `${adminLabel(post.type, "Post")} #${post.id}`;
}

/**
 * Compact, scannable post rows for Admin > Posts & content.
 * Every action is a labelled button (icon + word) with a tooltip and an
 * aria-label naming the post it acts on: no icon-only mystery buttons,
 * and the lightning bolt means Boost only (reach limiting uses a trend
 * arrow). Title/author/type/date/status are all visible without opening
 * the row, and the layout holds at 360px: meta wraps, actions wrap.
 */
export function AdminPostList({
  title,
  subtitle,
  rows,
  emptyLabel,
  onInspect,
  onInspectAuthor,
  onBoost,
  moderationEnabled,
  onToggleHidden,
  onLimitDistribution,
  onDelete,
}: {
  title: string;
  subtitle: string;
  rows: any[];
  emptyLabel: string;
  onInspect: (post: any) => void;
  onInspectAuthor?: (authorId: number) => void;
  onBoost?: (post: any) => void;
  moderationEnabled?: boolean;
  onToggleHidden?: (post: any) => void;
  onLimitDistribution?: (post: any) => void;
  onDelete?: (post: any) => void;
}) {
  const t = useT();
  return (
    <section aria-label={title} className="min-w-0 overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
      <div className="border-b border-border/70 px-3 py-3 sm:px-5">
        <h2 className="text-sm font-semibold">{title}</h2>
        <p className="text-xs text-muted-foreground">{subtitle}</p>
      </div>
      <div className="divide-y divide-border/60">
        {rows.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">{emptyLabel}</p>
        ) : rows.map((post) => {
          const label = postTitle(post);
          const date = formatAdminPostDate(post.createdAt);
          const author = post.authorDisplayName || (post.authorUsername ? `@${post.authorUsername}` : null);
          const hidden = Boolean(post.moderationHiddenAt);
          const limited = Boolean(post.distributionLimited);
          const actionClass = "h-8 shrink-0 px-2 text-xs";
          return (
            <article key={post.id} className="min-w-0 px-3 py-2.5 sm:px-5">
              <div className="flex min-w-0 items-start gap-2">
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => onInspect(post)}
                    title={label}
                    aria-label={t("admin.inspectPostNamed", "Inspect post: {{v1}}", { v1: label })}
                    className="block max-w-full truncate text-start text-sm font-medium leading-snug hover:text-primary hover:underline"
                  >
                    {label}
                  </button>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
                    {author && post.authorId && onInspectAuthor ? (
                      <button
                        type="button"
                        onClick={() => onInspectAuthor(post.authorId)}
                        title={t("admin.inspectAuthorNamed", "Inspect author {{v1}}", { v1: author })}
                        aria-label={t("admin.inspectAuthorNamed", "Inspect author {{v1}}", { v1: author })}
                        className="max-w-full truncate font-medium text-foreground/80 hover:text-primary hover:underline"
                      >
                        {author}{post.authorUsername && post.authorDisplayName ? ` @${post.authorUsername}` : ""}
                      </button>
                    ) : author ? <span className="max-w-full truncate font-medium text-foreground/80">{author}</span> : null}
                    {post.type && <span aria-hidden="true">·</span>}
                    {post.type && <span>{adminLabel(post.type)}</span>}
                    {date && <span aria-hidden="true">·</span>}
                    {date && <time dateTime={new Date(post.createdAt).toISOString()}>{date}</time>}
                    <span aria-hidden="true">·</span>
                    <span>#{post.id}</span>
                  </p>
                </div>
                <Badge
                  variant={post.isDeleted || hidden ? "destructive" : !post.isPublished || post.isArchived ? "secondary" : "outline"}
                  className="mt-0.5 shrink-0 px-1.5 py-0 text-[10px] leading-5"
                >
                  {postStatusLabel(post)}
                </Badge>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={t("admin.actionsForPost", "Actions for post: {{v1}}", { v1: label })}>
                <Button
                  variant="outline" size="sm" className={actionClass} onClick={() => onInspect(post)}
                  title={t("admin.inspectPostHint", "Inspect this post inside Admin")}
                  aria-label={t("admin.inspectPostNamed", "Inspect post: {{v1}}", { v1: label })}
                >
                  <FileSearch aria-hidden="true" />{t("admin.inspect", "Inspect")}
                </Button>
                {onBoost && !post.isDeleted && !post.isArchived && (
                  <Button
                    variant="outline" size="sm" className={actionClass} onClick={() => onBoost(post)}
                    title={t("admin.boostPostHint", "Grant this post a free editorial boost")}
                    aria-label={t("admin.boostPostNamed", "Boost post: {{v1}}", { v1: label })}
                  >
                    <Zap aria-hidden="true" />{t("admin.boostAction", "Boost")}
                  </Button>
                )}
                {moderationEnabled && onToggleHidden && !post.isDeleted && (post.isPublished || hidden) && (
                  <Button
                    variant="outline" size="sm" className={actionClass} onClick={() => onToggleHidden(post)}
                    title={hidden ? t("admin.unhidePostHint", "Make this post visible again") : t("admin.hidePostHint", "Hide this post from everyone except staff")}
                    aria-label={hidden
                      ? t("admin.unhidePostNamed", "Unhide post: {{v1}}", { v1: label })
                      : t("admin.hidePostNamed", "Hide post: {{v1}}", { v1: label })}
                  >
                    {hidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                    {hidden ? t("ui.unhide", "Unhide") : t("ui.hide", "Hide")}
                  </Button>
                )}
                {moderationEnabled && onLimitDistribution && !post.isDeleted && (
                  <Button
                    variant={limited ? "secondary" : "outline"} size="sm" className={actionClass} onClick={() => onLimitDistribution(post)}
                    title={limited ? t("admin.restoreReachHint", "Restore this post's normal distribution") : t("admin.limitReachHint", "Limit how far this post is distributed, without hiding it")}
                    aria-label={limited
                      ? t("admin.restoreReachNamed", "Restore reach for post: {{v1}}", { v1: label })
                      : t("admin.limitReachNamed", "Limit reach for post: {{v1}}", { v1: label })}
                  >
                    {limited ? <TrendingUp aria-hidden="true" /> : <TrendingDown aria-hidden="true" />}
                    {limited ? t("admin.restoreReach", "Restore reach") : t("admin.limitReach", "Limit reach")}
                  </Button>
                )}
                {moderationEnabled && onDelete && (
                  <Button
                    variant="destructive" size="sm" className={actionClass} onClick={() => onDelete(post)}
                    title={t("admin.deletePostHint", "Permanently delete this post")}
                    aria-label={t("admin.deletePostNamed", "Delete post: {{v1}}", { v1: label })}
                  >
                    <Trash2 aria-hidden="true" />{t("common.delete", "Delete")}
                  </Button>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
