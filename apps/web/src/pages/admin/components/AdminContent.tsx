import { useEffect, useState } from "react";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Eye, EyeOff, Search, Trash2, Zap } from "lucide-react";
import { AdminOverviewStats } from "./AdminOverviewStats";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import { adminLabel } from "./adminLabels";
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
        title: changes.hidden === true ? "Post taken down"
          : changes.hidden === false ? "Post restored"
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
  return <>
    <AdminOverviewStats items={[
      { label: t("ui.totalPosts", "Total posts"), value: totalPosts, detail: showDeletedPosts ? "Includes deleted posts" : "All non-deleted posts" },
      { label: t("ui.publishedPosts", "Published posts"), value: publishedPosts, detail: t("admin.amongPostsOnThisPage", "Among {{v1}} posts on this page", { v1: posts.length }) },
      { label: t("ui.pendingReports", "Pending reports"), value: pendingReports, detail: t("admin.awaitingReviewAmongLoaded", "Awaiting review among {{v1}} loaded", { v1: reports.length }) },
      { label: t("ui.totalReports", "Total reports"), value: totalReports },
    ]} />
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input value={search} onChange={(event) => { setSearch(event.target.value); setPostPage(1); }} placeholder={t("ui.searchPostTextCreatorTypeOr", "Search post text, creator, type, or ID")} className="ps-9" />
        </div>
        {canModerateContent && <label className="flex items-center gap-2 text-sm"><Switch checked={showDeletedPosts} onCheckedChange={setShowDeletedPosts} /><span>{t("ui.showDeletedPosts", "Show deleted posts")}</span></label>}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          <List title={t("ui.posts", "Posts ({{v1}})", { v1: totalPostMatches })} rows={posts.filter((post) => `${post.id} ${post.type} ${post.title} ${post.content} ${post.authorDisplayName} ${post.authorUsername}`.toLowerCase().includes(needle))} label={(post) => post.title || `${post.type || "Post"} #${post.id}`} inspectLabel="View post" onInspect={openPostPreview} onInspectAuthor={(authorId) => setInspectTarget({ kind: "user", id: authorId })} actionLabel={canGrantBoost ? "Grant Boost" : undefined} onAction={canGrantBoost ? (post) => setBoostPost(post) : undefined} moderationEnabled={canModerateContent} onTakeDown={(post) => void moderatePost(post, { hidden: !post.moderationHiddenAt })} onLimitDistribution={(post) => void moderatePost(post, { distributionLimited: !post.distributionLimited })} onDelete={(post) => setPendingDelete({ type: "post", id: post.id, label: post.title || `${post.type || "Post"} #${post.id}` })} maxRows={50} />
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
function List({
  title,
  rows,
  label,
  actionLabel,
  onAction,
  inspectLabel,
  onInspect,
  onInspectAuthor,
  moderationEnabled,
  onTakeDown,
  onLimitDistribution,
  onDelete,
  maxRows = 8,
}: {
  title: string;
  rows: any[];
  label: (row: any) => string;
  actionLabel?: string;
  onAction?: (row: any) => void;
  inspectLabel?: string;
  onInspect?: (row: any) => void;
  onInspectAuthor?: (authorId: number) => void;
  moderationEnabled?: boolean;
  onTakeDown?: (row: any) => void;
  onLimitDistribution?: (row: any) => void;
  onDelete?: (row: any) => void;
  maxRows?: number;
}) {
  const t = useT();
  return (
    <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
      <div className="border-b border-border/70 px-4 py-3 sm:px-5"><h2 className="text-sm font-semibold">{title}</h2><p className="text-xs text-muted-foreground">{t("ui.openAnyPostToInspectIt", "Open any post to inspect it inline, with moderation actions.")}</p></div>
      <div className="divide-y divide-border/60">
        {rows.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">{t("ui.nothingNeedsAttentionHere", "Nothing needs attention here.")}</p> : rows.slice(0, maxRows).map((row) => {
          const authorUsername = row.authorUsername || row.target?.username;
          const status = row.isDeleted ? "deleted"
            : row.moderationHiddenAt ? "taken down"
              : row.isArchived ? "archived"
                : row.distributionLimited ? "distribution limited"
                  : row.status || (typeof row.isPublished === "boolean" ? row.isPublished ? "published" : "draft" : "published");
          return (
            <div key={row.id} className="flex flex-wrap items-center gap-2 px-3 py-3 sm:gap-3 sm:px-5">
              <div className="min-w-0 flex-1">
                <button type="button" onClick={() => onInspect?.(row)} className="block max-w-full text-start hover:underline" aria-label={t("ui.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: label(row) })}>
                  <span className="block truncate text-sm font-medium">{label(row)}</span>
                </button>
                {authorUsername && row.authorId && onInspectAuthor
                  ? <button type="button" onClick={() => onInspectAuthor(row.authorId)} className="mt-0.5 block max-w-full truncate text-start text-xs text-muted-foreground hover:text-primary hover:underline">{t("ui.inspect", "Inspect @")}{authorUsername}</button>
                  : <p className="truncate text-xs text-muted-foreground">{row.authorDisplayName || (row.category ? adminLabel(row.category) : t("ui.awaitingReview", "Awaiting review"))}</p>}
              </div>
              <Badge variant={status === "pending" || status === "draft" ? "secondary" : status === "deleted" ? "destructive" : "outline"} className="text-[10px]">{adminLabel(status)}</Badge>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                {inspectLabel && onInspect && <Button variant="ghost" size="sm" onClick={() => onInspect(row)} title={inspectLabel}><Eye className="h-4 w-4" /><span className="sr-only">{inspectLabel}</span></Button>}
                {actionLabel && onAction && !row.isDeleted && !row.isArchived && <Button variant="outline" size="sm" onClick={() => onAction(row)}><Zap className="me-1.5 h-3.5 w-3.5" />{actionLabel}</Button>}
                {moderationEnabled && onTakeDown && !row.isDeleted && (row.isPublished || row.moderationHiddenAt) && (
                  <Button variant="outline" size="sm" onClick={() => onTakeDown(row)} title={row.moderationHiddenAt ? t("ui.restoreVisibility", "Restore visibility") : t("ui.takeDown", "Take down")}>
                    {row.moderationHiddenAt ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                    <span className="sr-only">{row.moderationHiddenAt ? t("ui.restoreVisibility", "Restore visibility") : t("ui.takeDown", "Take down")}</span>
                  </Button>
                )}
                {moderationEnabled && onLimitDistribution && !row.isDeleted && (
                  <Button variant={row.distributionLimited ? "secondary" : "outline"} size="sm" onClick={() => onLimitDistribution(row)} title={row.distributionLimited ? t("ui.restoreDistribution", "Restore distribution") : t("ui.limitDistribution", "Limit distribution")}>
                    <Zap className="h-4 w-4" /><span className="sr-only">{row.distributionLimited ? t("ui.restoreDistribution", "Restore distribution") : t("ui.limitDistribution", "Limit distribution")}</span>
                  </Button>
                )}
                {moderationEnabled && onDelete && <Button variant="destructive" size="sm" onClick={() => onDelete(row)} title={t("ui.permanentlyDelete", "Permanently delete")}><Trash2 className="h-4 w-4" /><span className="sr-only">{t("ui.permanentlyDelete", "Permanently delete")}</span></Button>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}