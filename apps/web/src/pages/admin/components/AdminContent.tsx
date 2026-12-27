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
import { Link } from "wouter";
import { safeHtml } from "@/lib/sanitize";
import { mediaUrl } from "@/lib/api";
import { AdminOverviewStats } from "./AdminOverviewStats";

export default function AdminContent({ token, toast, currentUser }: AdminProps) {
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
  const [previewPost, setPreviewPost] = useState<any | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [engagement, setEngagement] = useState<any | null>(null);
  const [engagementLoading, setEngagementLoading] = useState(false);
  const [engagementError, setEngagementError] = useState<string | null>(null);
  const [comments, setComments] = useState<any[]>([]);
  const [commentsTotal, setCommentsTotal] = useState(0);
  const [commentPage, setCommentPage] = useState(1);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ type: "post" | "comment"; id: number; label: string } | null>(null);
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
        if (active) toast({ title: "Could not load content", description: err.message, variant: "destructive" });
      });
    return () => { active = false; };
  }, [fetchAdmin, toast, showDeletedPosts, search, postPage]);
  useEffect(() => {
    let active = true;
    void fetchAdmin("/api/admin/reports?limit=100")
      .then((result) => {
        if (!active) return;
        setReports(result.reports ?? result);
        setTotalReports(Number(result.total ?? result.reports?.length ?? 0));
      })
      .catch((err) => {
        if (active) toast({ title: "Could not load reports", description: err.message, variant: "destructive" });
      });
    return () => { active = false; };
  }, [fetchAdmin, toast]);
  useEffect(() => {
    if (!previewPost || !canModerateContent) return;
    let active = true;
    setCommentsLoading(true);
    setCommentsError(null);
    void fetchAdmin(`/api/admin/posts/${previewPost.id}/comments?page=${commentPage}&limit=100`)
      .then((result) => {
        if (!active) return;
        setComments(result.comments ?? []);
        setCommentsTotal(Number(result.total ?? result.comments?.length ?? 0));
      })
      .catch((err) => {
        if (active) setCommentsError(err instanceof Error ? err.message : "Could not load comments");
      })
      .finally(() => {
        if (active) setCommentsLoading(false);
      });
    return () => { active = false; };
  }, [fetchAdmin, previewPost?.id, commentPage, canModerateContent]);
  const grantBoost = async () => {
    if (!boostPost) return;
    setGranting(true);
    try {
      await fetchAdmin(`/api/admin/posts/${boostPost.id}/grant-boost`, { method: "POST", body: JSON.stringify({ plan, reason: reason.trim() || undefined }) });
      toast({ title: "Boost granted", description: `${boostPost.title || "Post"} now has a free editorial boost.` });
      setBoostPost(null);
      setReason("");
    } catch (err: any) {
      toast({ title: "Could not grant boost", description: err.message, variant: "destructive" });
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
      setPreviewPost((current: any | null) => current?.id === post.id ? { ...current, ...updatedPost } : current);
      toast({
        title: changes.hidden === true ? "Post taken down"
          : changes.hidden === false ? "Post restored"
            : changes.distributionLimited ? "Distribution limited"
              : "Distribution restored",
        description: `${post.title || `${post.type || "Post"} #${post.id}`} moderation state updated.`,
      });
    } catch (err) {
      toast({ title: "Could not update moderation", description: err instanceof Error ? err.message : "Request failed", variant: "destructive" });
    }
  };
  const confirmPermanentDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      if (pendingDelete.type === "post") {
        await fetchAdmin(`/api/admin/posts/${pendingDelete.id}`, { method: "DELETE" });
        setPosts((current) => current.filter((post) => post.id !== pendingDelete.id));
        setTotalPosts((current) => Math.max(0, current - 1));
        setTotalPostMatches((current) => Math.max(0, current - 1));
        setPreviewPost((current: any | null) => current?.id === pendingDelete.id ? null : current);
        toast({ title: "Content permanently deleted", description: pendingDelete.label });
      } else {
        const result = await fetchAdmin(`/api/admin/comments/${pendingDelete.id}`, { method: "DELETE" });
        const deletedIds = new Set<number>(result.deletedIds ?? [pendingDelete.id]);
        setComments((current) => current.filter((comment) => !deletedIds.has(comment.id)));
        setCommentsTotal((current) => Math.max(0, current - deletedIds.size));
        toast({ title: "Comment permanently deleted", description: `${deletedIds.size} comment${deletedIds.size === 1 ? "" : "s"} removed including replies.` });
      }
      setPendingDelete(null);
    } catch (err) {
      toast({ title: "Could not delete content", description: err instanceof Error ? err.message : "Request failed", variant: "destructive" });
    } finally {
      setDeleting(false);
    }
  };
  const openPostPreview = async (post: any) => {
    setPreviewPost(post);
    setEngagement(null);
    setEngagementError(null);
    setComments([]);
    setCommentsTotal(0);
    setCommentPage(1);
    setCommentsError(null);
    setPreviewLoading(true);
    try {
      const loadedPost = await fetchAdmin(`/api/admin/posts/${post.id}`);
      setPreviewPost(loadedPost);
      if (currentUser.role === "super_admin") {
        setEngagementLoading(true);
        try {
          setEngagement(await fetchAdmin(`/api/admin/posts/${post.id}/engagement`));
        } catch (err) {
          setEngagementError(err instanceof Error ? err.message : "Could not load post engagement");
        } finally {
          setEngagementLoading(false);
        }
      }
    } catch (err) {
      setPreviewPost(null);
      toast({ title: "Could not load post", description: err instanceof Error ? err.message : "Request failed", variant: "destructive" });
    } finally {
      setPreviewLoading(false);
    }
  };
  const moderateReportTarget = async (report: any, kind: "warn" | "strike") => {
    const targetUserId = report.targetType === "user" ? report.targetId
      : report.targetType === "message" ? report.target?.senderId
      : report.target?.authorId;
    if (!targetUserId) return;
    const reason = window.prompt(`${kind === "warn" ? "Warn" : "Strike"} the author of this reported ${report.targetType}? ${kind === "warn" ? "They are notified and a severity 1 strike is recorded." : "A severity 3 strike is recorded and they can appeal."} Reason:`, report.reason || "");
    if (!reason || reason.trim().length < 5) return;
    try {
      await fetchAdmin(kind === "warn" ? `/api/admin/users/${targetUserId}/warn` : `/api/admin/users/${targetUserId}/strikes`, {
        method: "POST",
        body: JSON.stringify(kind === "warn" ? { reason: reason.trim(), reportId: report.id } : { reason: reason.trim(), severity: 3 }),
      });
      toast({ title: kind === "warn" ? "Warning issued" : "Strike issued" });
    } catch (err) {
      toast({ title: `Could not issue ${kind}`, description: err instanceof Error ? err.message : "Request failed", variant: "destructive" });
    }
  };
  const reviewReport = async (report: any, action: "resolve" | "dismiss") => {
    if (!window.confirm(action === "resolve"
      ? `Resolve report #${report.id}? It leaves the pending queue as actioned. The reported content itself is not changed by resolving.`
      : `Dismiss report #${report.id}? It leaves the pending queue with no action taken on the reported ${report.targetType}.`)) return;
    try {
      await fetchAdmin(`/api/admin/reports/${report.id}/${action}`, { method: "PATCH", body: JSON.stringify({}) });
      setReports((current) => current.map((item) => item.id === report.id
        ? { ...item, status: action === "resolve" ? "resolved" : "dismissed" } : item));
      toast({ title: action === "resolve" ? "Report resolved" : "Report dismissed" });
    } catch (err) {
      toast({ title: `Could not ${action} report`, description: err instanceof Error ? err.message : "Request failed", variant: "destructive" });
    }
  };
  const needle = search.trim().toLowerCase();
  const canGrantBoost = currentUser.role === "admin" || currentUser.role === "super_admin";
  const pendingReports = reports.filter((report) => report.status === "pending").length;
  const publishedPosts = posts.filter((post) => post.isPublished && !post.isDeleted).length;
  return <>
    <AdminOverviewStats items={[
      { label: "Total posts", value: totalPosts, detail: showDeletedPosts ? "Includes deleted posts" : "All non-deleted posts" },
      { label: "Published posts", value: publishedPosts, detail: `Among ${posts.length} posts on this page` },
      { label: "Pending reports", value: pendingReports, detail: `Awaiting review among ${reports.length} loaded` },
      { label: "Total reports", value: totalReports },
    ]} />
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input value={search} onChange={(event) => { setSearch(event.target.value); setPostPage(1); }} placeholder="Search post text, creator, type, or ID" className="ps-9" />
        </div>
        {canModerateContent && <label className="flex items-center gap-2 text-sm"><Switch checked={showDeletedPosts} onCheckedChange={setShowDeletedPosts} /><span>Show deleted posts</span></label>}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          <List title={`Posts (${totalPostMatches})`} rows={posts.filter((post) => `${post.id} ${post.type} ${post.title} ${post.content} ${post.authorDisplayName} ${post.authorUsername}`.toLowerCase().includes(needle))} label={(post) => post.title || `${post.type || "Post"} #${post.id}`} inspectLabel="View post" onInspect={(post) => void openPostPreview(post)} actionLabel={canGrantBoost ? "Grant Boost" : undefined} onAction={canGrantBoost ? (post) => setBoostPost(post) : undefined} moderationEnabled={canModerateContent} onTakeDown={(post) => void moderatePost(post, { hidden: !post.moderationHiddenAt })} onLimitDistribution={(post) => void moderatePost(post, { distributionLimited: !post.distributionLimited })} onDelete={(post) => setPendingDelete({ type: "post", id: post.id, label: post.title || `${post.type || "Post"} #${post.id}` })} maxRows={50} />
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">Page {postPage} · {totalPostMatches} matching posts</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={postPage <= 1} onClick={() => setPostPage((page) => page - 1)}>Previous</Button>
              <Button variant="outline" size="sm" disabled={postPage * 50 >= totalPostMatches} onClick={() => setPostPage((page) => page + 1)}>Next</Button>
            </div>
          </div>
        </div>
        <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
          <h3 className="border-b border-border/70 px-5 py-4 text-sm font-semibold">Reports ({reports.length})</h3>
          <div className="divide-y divide-border/60">
            {reports.filter((report) => `${report.reason} ${report.status}`.toLowerCase().includes(needle)).map((report) => (
              <div key={report.id} className="px-5 py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 flex-1 truncate text-sm font-medium">{report.reason || report.category || "Reported item"}</p>
                  <Badge variant={report.status === "pending" ? "destructive" : "secondary"} className="text-[10px] capitalize">{report.status}</Badge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {report.targetType} #{report.targetId}
                  {report.reporter ? ` · reported by @${report.reporter.username}` : ""}
                  {report.priority ? ` · ${report.priority} priority` : ""}
                </p>
                <ReportTargetPreview report={report} onPreviewPost={(postId) => void openPostPreview({ id: postId })} />
                {report.status === "pending" && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => void reviewReport(report, "resolve")}>Resolve</Button>
                    <Button size="sm" variant="ghost" onClick={() => void reviewReport(report, "dismiss")}>Dismiss</Button>
                    {(report.targetType === "user" || report.target?.authorId || report.target?.senderId) && <>
                      <Button size="sm" variant="outline" onClick={() => void moderateReportTarget(report, "warn")}>Warn author</Button>
                      <Button size="sm" variant="outline" onClick={() => void moderateReportTarget(report, "strike")}>Strike author</Button>
                    </>}
                  </div>
                )}
              </div>
            ))}
            {reports.length === 0 && <p className="p-8 text-center text-sm text-muted-foreground">No reports.</p>}
          </div>
        </section>
      </div>
    </div>
    <Dialog open={!!boostPost} onOpenChange={(open) => { if (!open) { setBoostPost(null); setReason(""); } }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Grant Boost</DialogTitle><DialogDescription>Give this post a free editorial campaign. The creator will not be charged.</DialogDescription></DialogHeader>
        <p className="text-sm font-medium">{boostPost?.title || "Untitled post"}</p>
        <label className="space-y-2 text-sm font-medium">Plan<select value={plan} onChange={(event) => setPlan(event.target.value as typeof plan)} className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"><option value="starter">Starter · 2 days</option><option value="growth">Growth · 7 days</option><option value="spotlight">Spotlight · 15 days</option></select></label>
        <label className="space-y-2 text-sm font-medium">Reason <span className="font-normal text-muted-foreground">(optional)</span><Textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} rows={3} placeholder="Why was this post selected?" /></label>
        <DialogFooter><Button variant="outline" onClick={() => setBoostPost(null)}>Cancel</Button><Button onClick={() => void grantBoost()} disabled={granting}><Zap className="me-2 h-4 w-4" />{granting ? "Granting..." : "Confirm Grant"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={!!previewPost} onOpenChange={(open) => { if (!open) setPreviewPost(null); }}>
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{previewPost?.title || `Post #${previewPost?.id ?? ""}`}</DialogTitle>
          <DialogDescription>
            {previewPost?.authorDisplayName || previewPost?.authorUsername || "Unknown creator"}
            {previewPost?.authorUsername ? ` · @${previewPost.authorUsername}` : ""}
            {previewPost ? ` · ${previewPost.moderationHiddenAt ? "Taken down" : previewPost.isDeleted ? "Deleted" : previewPost.isArchived ? "Archived" : previewPost.isPublished ? "Published" : "Draft"}` : ""}
          </DialogDescription>
        </DialogHeader>
        {previewLoading ? <p className="py-8 text-sm text-muted-foreground">Loading post…</p> : previewPost && (
          <div className="space-y-4">
            {canModerateContent && !previewPost.isDeleted && (
              <section className="space-y-3 rounded-lg border border-border p-3" aria-label="Post moderation controls">
                <h3 className="text-sm font-semibold">Moderation controls</h3>
                <div className="flex flex-wrap gap-2">
                  {(previewPost.isPublished || previewPost.moderationHiddenAt) && (
                    <Button variant="outline" size="sm" onClick={() => void moderatePost(previewPost, { hidden: !previewPost.moderationHiddenAt })}>
                      {previewPost.moderationHiddenAt ? <Eye className="me-2 h-4 w-4" /> : <EyeOff className="me-2 h-4 w-4" />}
                      {previewPost.moderationHiddenAt ? "Restore visibility" : "Take down"}
                    </Button>
                  )}
                  <Button variant="outline" size="sm" onClick={() => void moderatePost(previewPost, { distributionLimited: !previewPost.distributionLimited })}>
                    <Zap className="me-2 h-4 w-4" />
                    {previewPost.distributionLimited ? "Restore distribution" : "Limit distribution"}
                  </Button>
                  <Button variant="destructive" size="sm" onClick={() => setPendingDelete({ type: "post", id: previewPost.id, label: previewPost.title || `${previewPost.type || "Post"} #${previewPost.id}` })}>
                    <Trash2 className="me-2 h-4 w-4" /> Permanently delete
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">Distribution limits remove this post from ranked feeds, trends, recommendations, and Spark discovery without deleting its direct page.</p>
              </section>
            )}
            {previewPost.imageUrl && <img src={mediaUrl(previewPost.imageUrl)} alt="Post media" className="max-h-80 w-full rounded-lg object-contain bg-muted" />}
            {previewPost.excerpt && <p className="text-sm font-medium text-muted-foreground">{previewPost.excerpt}</p>}
            <div className="prose prose-sm dark:prose-invert max-w-none" dangerouslySetInnerHTML={{ __html: safeHtml(previewPost.content || "") }} />
            {canModerateContent && (
              <section className="space-y-3 border-t border-border pt-4" aria-label="Post comments moderation">
                <h3 className="text-sm font-semibold">Comments</h3>
                {commentsLoading && <p className="text-sm text-muted-foreground">Loading comments…</p>}
                {commentsError && <p className="text-sm text-destructive">{commentsError}</p>}
                {!commentsLoading && !commentsError && comments.length === 0 && <p className="text-sm text-muted-foreground">No comments on this post.</p>}
                {comments.length > 0 && (
                  <ul className="max-h-80 space-y-3 overflow-y-auto">
                    {comments.map((comment) => (
                      <li key={comment.id} className="flex items-start gap-3 rounded-md border border-border/70 p-3">
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-medium">{comment.authorDisplayName || `@${comment.authorUsername}`} <span className="font-normal text-muted-foreground">@{comment.authorUsername} · {new Date(comment.createdAt).toLocaleString()}</span></p>
                          <p className="mt-1 whitespace-pre-wrap break-words text-sm">{comment.content}</p>
                        </div>
                        <Button variant="destructive" size="sm" aria-label={`Permanently delete comment ${comment.id}`} onClick={() => setPendingDelete({ type: "comment", id: comment.id, label: `Comment #${comment.id}` })}>
                          <Trash2 className="h-4 w-4" /><span className="sr-only">Delete</span>
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                {commentsTotal > 100 && (
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-xs text-muted-foreground">Page {commentPage} · {commentsTotal} comments</p>
                    <div className="flex gap-2">
                      <Button variant="outline" size="sm" disabled={commentPage <= 1} onClick={() => setCommentPage((page) => page - 1)}>Previous</Button>
                      <Button variant="outline" size="sm" disabled={commentPage * 100 >= commentsTotal} onClick={() => setCommentPage((page) => page + 1)}>Next</Button>
                    </div>
                  </div>
                )}
              </section>
            )}
            {Array.isArray(previewPost.attachments) && previewPost.attachments.length > 0 && (
              <div className="flex flex-wrap gap-2 border-t border-border pt-4">
                {previewPost.attachments.map((attachment: { url?: string; filename?: string; mimeType?: string }, index: number) => (
                  <a key={`${attachment.url}-${index}`} href={attachment.url ? mediaUrl(attachment.url) : undefined} target="_blank" rel="noreferrer" className="rounded-md border border-border px-3 py-2 text-sm hover:bg-muted">
                    {attachment.filename || attachment.mimeType || `Attachment ${index + 1}`}
                  </a>
                ))}
              </div>
            )}
            {currentUser.role === "super_admin" && (
              <section className="space-y-4 border-t border-border pt-4" aria-label="Post engagement details">
                <h3 className="text-sm font-semibold">Engagement details</h3>
                <p className="text-xs text-muted-foreground">Totals include all activity; each section shows the latest 100 entries.</p>
                {engagementLoading && <p className="text-sm text-muted-foreground">Loading likes, comments, shares, and reposts…</p>}
                {engagementError && <p className="text-sm text-destructive">{engagementError}</p>}
                {engagement && (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <EngagementList title={`Likes (${engagement.likes.total})`} rows={engagement.likes.users} empty="No likes yet." render={(row: any) => (
                      <>{row.displayName || `@${row.username}`} <span className="text-muted-foreground">· {new Date(row.createdAt).toLocaleString()}</span></>
                    )} />
                    <EngagementList title={`Reposts (${engagement.reposts.total})`} rows={engagement.reposts.users} empty="No reposts yet." render={(row: any) => (
                      <>{row.displayName || `@${row.username}`} <span className="text-muted-foreground">· {new Date(row.createdAt).toLocaleString()}</span></>
                    )} />
                    <EngagementList title={`Comments (${engagement.comments.total})`} rows={engagement.comments.items} empty="No comments yet." render={(row: any) => (
                      <><span className="font-medium">{row.displayName || `@${row.username}`}</span>{row.parentCommentId && <span className="text-muted-foreground"> · reply</span>}<p className="mt-1 whitespace-pre-wrap break-words">{row.content}</p><span className="text-muted-foreground">{new Date(row.createdAt).toLocaleString()} · {row.likeCount} likes</span></>
                    )} />
                    <EngagementList title={`Share events (${engagement.shares.total})`} rows={engagement.shares.items} empty="No tracked shares yet." render={(row: any) => (
                      <>{row.displayName || (row.username ? `@${row.username}` : "Anonymous link share")}<span className="text-muted-foreground"> · {row.source || "direct"} · {row.clickCount} click{row.clickCount === 1 ? "" : "s"} · {new Date(row.createdAt).toLocaleString()}</span></>
                    )} />
                  </div>
                )}
              </section>
            )}
          </div>
        )}
        <DialogFooter>
          {previewPost?.isPublished && !previewPost?.isDeleted && !previewPost?.isArchived && <Button asChild variant="outline"><Link href={`/post/${previewPost.id}`} target="_blank" rel="noreferrer">Open post page</Link></Button>}
          <Button variant="outline" onClick={() => setPreviewPost(null)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={!!pendingDelete} onOpenChange={(open) => { if (!open && !deleting) setPendingDelete(null); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Permanently delete {pendingDelete?.type === "comment" ? "comment" : "post"}?</DialogTitle>
          <DialogDescription>This action cannot be undone. {pendingDelete?.type === "post" ? "The post and its comments, reactions, and related records will be removed." : "The selected comment and all replies in its thread will be removed."}</DialogDescription>
        </DialogHeader>
        <p className="break-words text-sm font-medium">{pendingDelete?.label}</p>
        <DialogFooter>
          <Button variant="outline" disabled={deleting} onClick={() => setPendingDelete(null)}>Cancel</Button>
          <Button variant="destructive" disabled={deleting} onClick={() => void confirmPermanentDelete()}>{deleting ? "Deleting…" : "Permanently delete"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
function ReportTargetPreview({ report, onPreviewPost }: { report: any; onPreviewPost: (postId: number) => void }) {
  const target = report.target;
  if (!target) {
    return <p className="mt-2 rounded-md bg-muted/30 p-3 text-xs text-muted-foreground">No preview available for this {report.targetType} (it may have been deleted).</p>;
  }
  if (report.targetType === "post") {
    return <div className="mt-2 rounded-md bg-muted/30 p-3 text-xs">
      <p className="font-medium">{target.title || `Post #${target.id}`}{target.isPublished === false ? " · unpublished" : ""}</p>
      {target.excerpt && <p className="mt-1 line-clamp-3 text-muted-foreground">{target.excerpt}</p>}
      <button type="button" className="mt-1 font-medium text-primary hover:underline" onClick={() => onPreviewPost(target.id)}>Preview full post</button>
    </div>;
  }
  if (report.targetType === "comment") {
    return <div className="mt-2 rounded-md bg-muted/30 p-3 text-xs">
      <p className="whitespace-pre-wrap break-words">{target.content}</p>
      <button type="button" className="mt-1 font-medium text-primary hover:underline" onClick={() => onPreviewPost(target.postId)}>Preview post with this comment</button>
    </div>;
  }
  if (report.targetType === "message") {
    return <div className="mt-2 rounded-md bg-muted/30 p-3 text-xs">
      <p className="font-medium">Reported message{target.sender?.username ? ` from @${target.sender.username}` : ""}</p>
      <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{target.content}</p>
    </div>;
  }
  if (report.targetType === "user") {
    return <div className="mt-2 rounded-md bg-muted/30 p-3 text-xs">
      <p className="font-medium">{target.displayName || `@${target.username}`} <span className="font-normal text-muted-foreground">@{target.username}{target.isBanned ? " · currently banned" : ""}</span></p>
      <Link href={`/profile/${encodeURIComponent(target.username)}`} target="_blank" rel="noreferrer" className="mt-1 inline-block font-medium text-primary hover:underline">Open profile</Link>
    </div>;
  }
  return null;
}
function EngagementList({ title, rows, empty, render }: { title: string; rows: any[]; empty: string; render: (row: any) => React.ReactNode }) {
  return <section className="min-w-0 rounded-lg border border-border/70 p-3">
    <h4 className="mb-2 text-xs font-semibold">{title}</h4>
    {rows.length === 0 ? <p className="text-xs text-muted-foreground">{empty}</p> : (
      <ul className="max-h-56 space-y-2 overflow-y-auto text-xs">
        {rows.map((row, index) => <li key={row.id ?? `${row.userId}-${row.createdAt}-${index}`} className="break-words border-t border-border/50 pt-2 first:border-0 first:pt-0">{render(row)}</li>)}
      </ul>
    )}
  </section>;
}
function List({
  title,
  rows,
  label,
  actionLabel,
  onAction,
  inspectLabel,
  onInspect,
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
  moderationEnabled?: boolean;
  onTakeDown?: (row: any) => void;
  onLimitDistribution?: (row: any) => void;
  onDelete?: (row: any) => void;
  maxRows?: number;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
      <div className="border-b border-border/70 px-5 py-4"><h2 className="text-sm font-semibold">{title}</h2></div>
      <div className="divide-y divide-border/60">
        {rows.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">Nothing needs attention here.</p> : rows.slice(0, maxRows).map((row) => {
          const href = row.targetType === "post" ? `/post/${row.targetId}` : row.targetType === "user" && row.target?.username ? `/profile/${row.target.username}` : `/post/${row.id}`;
          const authorUsername = row.authorUsername || row.target?.username;
          const status = row.isDeleted ? "deleted"
            : row.moderationHiddenAt ? "taken down"
              : row.isArchived ? "archived"
                : row.distributionLimited ? "distribution limited"
                  : row.status || (typeof row.isPublished === "boolean" ? row.isPublished ? "published" : "draft" : "published");
          return (
            <div key={row.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
              <div className="min-w-0 flex-1">
                {row.isDeleted || row.isArchived || row.moderationHiddenAt
                  ? <p className="truncate text-sm font-medium">{label(row)}</p>
                  : <Link href={href} target="_blank" rel="noreferrer" className="block hover:underline"><p className="truncate text-sm font-medium">{label(row)}</p></Link>}
                {authorUsername
                  ? <Link href={`/profile/${encodeURIComponent(authorUsername)}`} target="_blank" rel="noreferrer" className="mt-0.5 block truncate text-xs text-muted-foreground hover:text-primary hover:underline">Open @{authorUsername}</Link>
                  : <p className="truncate text-xs text-muted-foreground">{row.authorDisplayName || row.category || "Awaiting review"}</p>}
              </div>
              <Badge variant={status === "pending" || status === "draft" ? "secondary" : status === "deleted" ? "destructive" : "outline"} className="text-[10px] capitalize">{status}</Badge>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                {inspectLabel && onInspect && <Button variant="ghost" size="sm" onClick={() => onInspect(row)} title={inspectLabel}><Eye className="h-4 w-4" /><span className="sr-only">{inspectLabel}</span></Button>}
                {actionLabel && onAction && !row.isDeleted && !row.isArchived && <Button variant="outline" size="sm" onClick={() => onAction(row)}><Zap className="me-1.5 h-3.5 w-3.5" />{actionLabel}</Button>}
                {moderationEnabled && onTakeDown && !row.isDeleted && (row.isPublished || row.moderationHiddenAt) && (
                  <Button variant="outline" size="sm" onClick={() => onTakeDown(row)} title={row.moderationHiddenAt ? "Restore visibility" : "Take down"}>
                    {row.moderationHiddenAt ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                    <span className="sr-only">{row.moderationHiddenAt ? "Restore visibility" : "Take down"}</span>
                  </Button>
                )}
                {moderationEnabled && onLimitDistribution && !row.isDeleted && (
                  <Button variant={row.distributionLimited ? "secondary" : "outline"} size="sm" onClick={() => onLimitDistribution(row)} title={row.distributionLimited ? "Restore distribution" : "Limit distribution"}>
                    <Zap className="h-4 w-4" /><span className="sr-only">{row.distributionLimited ? "Restore distribution" : "Limit distribution"}</span>
                  </Button>
                )}
                {moderationEnabled && onDelete && <Button variant="destructive" size="sm" onClick={() => onDelete(row)} title="Permanently delete"><Trash2 className="h-4 w-4" /><span className="sr-only">Permanently delete</span></Button>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}