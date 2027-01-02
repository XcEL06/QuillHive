import { useEffect, useState } from 'react';
import { Timestamp } from '@/lib/postTimestamp';
import { Link, useRoute } from 'wouter';
import { AppLayout } from '@/components/layout/AppLayout';
import { BackButton } from '@/components/ui/BackButton';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { useAuthStore } from '@/store/auth';
import { useT } from '@/lib/i18n';
import { getStoredToken, apiFetch } from '@/lib/api';
import { BookOpen, Plus, Trash2, Loader2, Library, BellRing, Pencil, Flag, ArrowUp, ArrowDown, X } from 'lucide-react';
import { AiBadge, resolveIsAi } from '@/components/trust/AiBadge';
import { SeriesDiscovery } from './SeriesDiscovery';

type SeriesItem = {
  id: number;
  title: string;
  description?: string;
  coverImage?: string;
  createdAt: string;
  postCount?: number;
  userId?: number;
  isFollowing?: boolean;
  followerCount?: number;
  resumePost?: { id: number; title: string | null; percent: number } | null;
  posts?: Array<{ id: number; title: string; excerpt?: string | null; seriesOrder?: number | null }>; 
  authorId?: number;
  authorUsername?: string;
  authorDisplayName?: string;
  authorIsAi?: boolean;
  author?: { username?: string; displayName?: string; isAi?: boolean } | null;
  latestPartAt?: string | null;
};

export default function Series() {
  const { toast } = useToast();
  const t = useT();
  const token = getStoredToken();
  const { user } = useAuthStore();
  const [seriesList, setSeriesList] = useState<SeriesItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [seriesRoute, seriesRouteParams] = useRoute('/series/:id');
  const [selectedSeries, setSelectedSeries] = useState<SeriesItem | null>(null);
  const [loadError, setLoadError] = useState('');
  const [listError, setListError] = useState('');

  const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

  const fetchSeries = async () => {
    setLoading(true);
    setListError('');
    try {
      const res = await apiFetch('/api/series', { headers: authHeaders });
      if (!res.ok) throw new Error(t("ui.requestFailed", "Request failed ({{v1}})", { v1: res.status }));
      setSeriesList(await res.json());
    } catch (error) {
      setListError(error instanceof Error ? error.message : 'Request failed');
      toast({ title: t("ui.couldNotLoadSeries", "Could not load series"), description: error instanceof Error ? error.message : 'Request failed', variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!seriesRoute || !seriesRouteParams?.id) {
      if (!seriesRoute) fetchSeries();
      return;
    }
    let cancelled = false;
    setLoadError('');
    setSelectedSeries(null);
    apiFetch(`/api/series/${seriesRouteParams.id}`, { headers: authHeaders })
      .then(async res => {
        if (!res.ok) throw new Error(t("ui.requestFailed", "Request failed ({{v1}})", { v1: res.status }));
        return res.json();
      })
      .then(series => { if (!cancelled) setSelectedSeries(series); })
      .catch(error => { if (!cancelled) setLoadError(error instanceof Error ? error.message : 'Request failed'); });
    return () => { cancelled = true; };
  }, [seriesRoute, seriesRouteParams?.id]);

  const toggleSeriesFollow = async () => {
    if (!selectedSeries || !token) return;
    try {
      const method = selectedSeries.isFollowing ? "DELETE" : "POST";
      const response = await apiFetch(`/api/series/${selectedSeries.id}/follow`, { method, headers: authHeaders });
      const result = await response.json();
      if (!response.ok) throw new Error(result?.error || "Could not update series subscription.");
      setSelectedSeries((current) => current ? {
        ...current,
        isFollowing: Boolean(result.following),
        followerCount: Math.max(0, (current.followerCount ?? 0) + (result.following ? 1 : -1)),
      } : current);
      toast({
        title: result.following
          ? t('series.followingToast', 'Following, we will notify you when a new part is published.')
          : t('series.unfollowedToast', 'Unfollowed. You will no longer get new-part notifications for this series.'),
      });
    } catch (error) {
      toast({ title: t("ui.couldNotUpdateSeriesSubscription", "Could not update series subscription"), description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    }
  };

  const handleCreate = async () => {
    if (!title.trim()) { toast({ title: t("ui.titleIsRequired", "Title is required"), variant: 'destructive' }); return; }
    setSaving(true);
    try {
      const res = await apiFetch('/api/series', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ title, description }),
      });
      if (res.ok) {
        const s = await res.json();
        setSeriesList(prev => [s, ...prev]);
        setShowCreate(false);
        setTitle(''); setDescription('');
        toast({ title: t("ui.seriesCreated", "Series created!") });
      } else {
        const message = await res.text();
        toast({ title: t("ui.failedToCreateSeries", "Failed to create series"), description: message || t("ui.requestFailed", "Request failed ({{v1}})", { v1: res.status }), variant: 'destructive' });
      }
    } catch (error) {
      toast({ title: t("ui.errorCreatingSeries", "Error creating series"), description: error instanceof Error ? error.message : 'Request failed', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: number) => {
    if (!window.confirm(t("ui.permanentlyDeleteThisSeriesPostsIn", "Permanently delete this series? Posts in it will remain on your profile."))) return;
    try {
      const res = await apiFetch(`/api/series/${id}`, { method: 'DELETE', headers: authHeaders });
      if (!res.ok) throw new Error(t("ui.requestFailed", "Request failed ({{v1}})", { v1: res.status }));
      setSeriesList(prev => prev.filter(s => s.id !== id));
      toast({ title: t("ui.seriesDeleted", "Series deleted") });
    } catch (error) {
      toast({ title: t("ui.failedToDelete", "Failed to delete"), description: error instanceof Error ? error.message : 'Request failed', variant: 'destructive' });
    }
  };

  const [editingSeries, setEditingSeries] = useState<SeriesItem | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [addPostOpen, setAddPostOpen] = useState(false);
  const [myPosts, setMyPosts] = useState<Array<{ id: number; title?: string | null; excerpt?: string | null }>>([]);
  const [myPostsLoading, setMyPostsLoading] = useState(false);
  const [seriesActing, setSeriesActing] = useState<string | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState('spam');
  const [reportDetails, setReportDetails] = useState('');
  const [reportSending, setReportSending] = useState(false);

  const reloadSelected = async (id: number) => {
    const res = await apiFetch(`/api/series/${id}`, { headers: authHeaders });
    if (res.ok) setSelectedSeries(await res.json());
  };

  const openEdit = (series: SeriesItem) => {
    setEditingSeries(series);
    setEditTitle(series.title);
    setEditDescription(series.description ?? '');
  };

  const saveEdit = async () => {
    if (!editingSeries || !editTitle.trim()) {
      toast({ title: t("ui.titleIsRequired", "Title is required"), variant: 'destructive' });
      return;
    }
    setEditSaving(true);
    try {
      const res = await apiFetch(`/api/series/${editingSeries.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ title: editTitle.trim(), description: editDescription.trim() || null }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? t("ui.requestFailed", "Request failed ({{v1}})", { v1: res.status }));
      setSeriesList(prev => prev.map(item => item.id === editingSeries.id ? { ...item, ...data } : item));
      setSelectedSeries(prev => prev && prev.id === editingSeries.id ? { ...prev, ...data } : prev);
      setEditingSeries(null);
      toast({ title: t("ui.seriesUpdated", "Series updated") });
    } catch (error) {
      toast({ title: t("ui.couldNotUpdateSeries", "Could not update series"), description: error instanceof Error ? error.message : 'Request failed', variant: 'destructive' });
    } finally {
      setEditSaving(false);
    }
  };

  const openAddPost = async () => {
    setAddPostOpen(true);
    setMyPostsLoading(true);
    try {
      const res = await apiFetch('/api/posts?authorId=me&limit=30', { headers: authHeaders });
      const data = await res.json().catch(() => null);
      setMyPosts(Array.isArray(data?.posts) ? data.posts : Array.isArray(data) ? data : []);
    } catch {
      setMyPosts([]);
    } finally {
      setMyPostsLoading(false);
    }
  };

  const addPostToSeries = async (postId: number) => {
    if (!selectedSeries) return;
    setSeriesActing(`add-${postId}`);
    try {
      const order = (selectedSeries.posts?.length ?? 0);
      const res = await apiFetch(`/api/series/${selectedSeries.id}/posts/${postId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ order }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? t("ui.requestFailed", "Request failed ({{v1}})", { v1: res.status }));
      setAddPostOpen(false);
      await reloadSelected(selectedSeries.id);
      toast({ title: t("ui.postAddedToSeries", "Post added to series") });
    } catch (error) {
      toast({ title: t("ui.couldNotAddPost", "Could not add post"), description: error instanceof Error ? error.message : 'Request failed', variant: 'destructive' });
    } finally {
      setSeriesActing(null);
    }
  };

  const removePostFromSeries = async (postId: number) => {
    if (!selectedSeries) return;
    if (!window.confirm(t("ui.removeThisPostFromTheSeries", "Remove this post from the series? The post itself stays published."))) return;
    setSeriesActing(`remove-${postId}`);
    try {
      const res = await apiFetch(`/api/series/${selectedSeries.id}/posts/${postId}`, {
        method: 'DELETE', headers: authHeaders,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? t("ui.requestFailed", "Request failed ({{v1}})", { v1: res.status }));
      await reloadSelected(selectedSeries.id);
      toast({ title: t("ui.postRemovedFromSeries", "Post removed from series") });
    } catch (error) {
      toast({ title: t("ui.couldNotRemovePost", "Could not remove post"), description: error instanceof Error ? error.message : 'Request failed', variant: 'destructive' });
    } finally {
      setSeriesActing(null);
    }
  };

  /** Swap a part with its neighbour by rewriting both seriesOrder values. */
  const movePost = async (index: number, direction: -1 | 1) => {
    if (!selectedSeries?.posts) return;
    const posts = selectedSeries.posts;
    const other = index + direction;
    if (other < 0 || other >= posts.length) return;
    const a = posts[index];
    const b = posts[other];
    setSeriesActing(`move-${a.id}`);
    try {
      for (const [post, order] of [[a, other], [b, index]] as const) {
        const res = await apiFetch(`/api/series/${selectedSeries.id}/posts/${post.id}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({ order }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          throw new Error(data?.error ?? t("ui.requestFailed", "Request failed ({{v1}})", { v1: res.status }));
        }
      }
      await reloadSelected(selectedSeries.id);
    } catch (error) {
      toast({ title: t("ui.couldNotReorderParts", "Could not reorder parts"), description: error instanceof Error ? error.message : 'Request failed', variant: 'destructive' });
    } finally {
      setSeriesActing(null);
    }
  };

  const submitReport = async () => {
    if (!selectedSeries) return;
    setReportSending(true);
    try {
      const reason = reportDetails.trim()
        ? `${reportReason}: ${reportDetails.trim()}`.slice(0, 500)
        : reportReason;
      const res = await apiFetch(`/api/series/${selectedSeries.id}/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ reason }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? t("ui.requestFailed", "Request failed ({{v1}})", { v1: res.status }));
      setReportOpen(false);
      setReportDetails('');
      toast({ title: t("ui.reportSubmittedThanksOurTeamWill", "Report submitted. Thanks, our team will review this series.") });
    } catch (error) {
      toast({ title: t("ui.couldNotSubmitReport", "Could not submit report"), description: error instanceof Error ? error.message : 'Request failed', variant: 'destructive' });
    } finally {
      setReportSending(false);
    }
  };

  const editDialog = (
    <Dialog open={!!editingSeries} onOpenChange={(open) => { if (!open) setEditingSeries(null); }}>
      <DialogContent className="rounded-3xl">
        <DialogHeader>
          <DialogTitle>{t('series.edit', 'Edit series')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="series-edit-title">{t('series.titleLabel', 'Title')}</Label>
            <Input id="series-edit-title" maxLength={200} value={editTitle}
              onChange={e => setEditTitle(e.target.value)} className="rounded-xl" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="series-edit-description">{t('series.description', 'Description')}</Label>
            <Textarea id="series-edit-description" maxLength={1000} value={editDescription}
              onChange={e => setEditDescription(e.target.value)} className="rounded-xl resize-none" rows={3} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setEditingSeries(null)} className="rounded-xl">{t("common.cancel", "Cancel")}</Button>
          <Button onClick={() => void saveEdit()} disabled={editSaving} className="rounded-xl">
            {editSaving && <Loader2 className="w-4 h-4 me-2 animate-spin" />}
            {t('common.save', 'Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  if (seriesRoute) {
    return (
      <AppLayout>
        <div className="max-w-3xl mx-auto pb-20 pt-4 space-y-6">
          <BackButton />
          {loadError ? <p role="alert" className="text-destructive">{loadError}</p> : selectedSeries ? (
            <>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="break-words text-2xl font-bold leading-tight sm:text-3xl">{selectedSeries.title}</h1>
                  {selectedSeries.description && <p className="text-muted-foreground mt-2">{selectedSeries.description}</p>}
                  {(selectedSeries.authorDisplayName || selectedSeries.author?.displayName || selectedSeries.authorUsername || selectedSeries.author?.username) && (
                    <p className="mt-2 flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
                      {t("ui.by_df3f07", "by")} {selectedSeries.authorDisplayName || selectedSeries.author?.displayName || selectedSeries.authorUsername || selectedSeries.author?.username}
                      <AiBadge isAi={resolveIsAi(selectedSeries, selectedSeries.author)} />
                    </p>
                  )}
                  <p className="mt-2 text-xs text-muted-foreground">{selectedSeries.followerCount ?? 0} {t("ui.followers", "followers ·")} {selectedSeries.posts?.length ?? 0} {t("ui.visibleParts", "visible parts")}</p>
                  {selectedSeries.isFollowing && (
                    <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
                      <BellRing className="h-3.5 w-3.5" aria-hidden="true" />
                      {t('series.followingHint', 'You will be notified when a new part is published.')}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 flex-col gap-2">
                  {selectedSeries.resumePost && (
                    <Button asChild variant="secondary"><Link href={`/post/${selectedSeries.resumePost.id}#resume`}>{t("ui.resume_818ef8", "Resume ·")} {Math.round(selectedSeries.resumePost.percent)}%</Link></Button>
                  )}
                  {token && selectedSeries.userId !== user?.id && (
                    <Button
                      type="button"
                      variant={selectedSeries.isFollowing ? "secondary" : "outline"}
                      className="min-h-11"
                      aria-pressed={!!selectedSeries.isFollowing}
                      onClick={() => void toggleSeriesFollow()}
                    >
                      {selectedSeries.isFollowing ? t('common.following', 'Following') : t('series.follow', 'Follow series')}
                    </Button>
                  )}
                  {user && selectedSeries.userId !== undefined && selectedSeries.userId !== user.id && (
                    <Button asChild variant="ghost" size="sm"><Link href={`/messages?userId=${selectedSeries.userId}&contextType=series&contextId=${selectedSeries.id}`}>{t("ui.discussThisSeries", "Discuss this series")}</Link></Button>
                  )}
                  {user && selectedSeries.userId === user.id && (
                    <>
                      <Button type="button" variant="outline" size="sm" className="min-h-11 gap-1.5" onClick={() => openEdit(selectedSeries)}>
                        <Pencil className="w-3.5 h-3.5" aria-hidden="true" /> {t("ui.editSeries", "Edit series")}
                      </Button>
                      <Button type="button" variant="outline" size="sm" className="min-h-11 gap-1.5" onClick={() => void openAddPost()}>
                        <Plus className="w-3.5 h-3.5" aria-hidden="true" /> {t("ui.addAPost", "Add a post")}
                      </Button>
                    </>
                  )}
                  {user && selectedSeries.userId !== undefined && selectedSeries.userId !== user.id && (
                    <Button type="button" variant="ghost" size="sm" className="min-h-11 gap-1.5 text-muted-foreground" onClick={() => setReportOpen(true)}>
                      <Flag className="w-3.5 h-3.5" aria-hidden="true" /> {t("ui.reportSeries", "Report series")}
                    </Button>
                  )}
                </div>
              </div>
              <div className="space-y-3">
                {selectedSeries.posts?.map((post, index) => {
                  const isOwner = !!user && selectedSeries.userId === user.id;
                  return (
                    <div key={post.id} className="flex items-stretch gap-2">
                      <Link href={`/post/${post.id}`} className="min-w-0 flex-1">
                        <Card className="rounded-xl hover:shadow-md transition-shadow cursor-pointer h-full">
                          <CardContent className="p-4">
                            <p className="font-medium">{index + 1}. {post.title || t("ui.untitledPost", "Untitled post")}</p>
                            {post.excerpt && <p className="text-sm text-muted-foreground line-clamp-2 mt-0.5">{post.excerpt}</p>}
                          </CardContent>
                        </Card>
                      </Link>
                      {isOwner && (
                        <div className="flex shrink-0 flex-col justify-center gap-1">
                          <Button type="button" variant="ghost" size="icon" className="min-h-11 min-w-11"
                            disabled={index === 0 || seriesActing !== null}
                            onClick={() => void movePost(index, -1)}
                            aria-label={t("ui.movePartUp", "Move part {{v1}} up: {{v2}}", { v1: index + 1, v2: post.title || 'Untitled post' })}>
                            <ArrowUp className="w-4 h-4" aria-hidden="true" />
                          </Button>
                          <Button type="button" variant="ghost" size="icon" className="min-h-11 min-w-11"
                            disabled={index === (selectedSeries.posts?.length ?? 1) - 1 || seriesActing !== null}
                            onClick={() => void movePost(index, 1)}
                            aria-label={t("ui.movePartDown", "Move part {{v1}} down: {{v2}}", { v1: index + 1, v2: post.title || 'Untitled post' })}>
                            <ArrowDown className="w-4 h-4" aria-hidden="true" />
                          </Button>
                          <Button type="button" variant="ghost" size="icon"
                            className="min-h-11 min-w-11 text-destructive hover:bg-destructive/10"
                            disabled={seriesActing !== null}
                            onClick={() => void removePostFromSeries(post.id)}
                            aria-label={t("ui.removeFromSeries", "Remove from series: {{v1}}", { v1: post.title || 'Untitled post' })}>
                            {seriesActing === `remove-${post.id}`
                              ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                              : <X className="w-4 h-4" aria-hidden="true" />}
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
                {!selectedSeries.posts?.length && <p className="text-muted-foreground">{t("ui.thisSeriesHasNoPublishedPosts", "This series has no published posts yet.")}</p>}
              </div>

              {editDialog}

              <Dialog open={addPostOpen} onOpenChange={setAddPostOpen}>
                <DialogContent className="rounded-3xl">
                  <DialogHeader>
                    <DialogTitle>{t("ui.addOneOfYourPosts", "Add one of your posts")}</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-2 max-h-80 overflow-y-auto pe-1">
                    {myPostsLoading ? (
                      <div className="h-24 rounded-xl bg-muted animate-pulse" />
                    ) : myPosts.length === 0 ? (
                      <p className="py-6 text-center text-sm text-muted-foreground">
                        {t("ui.noPublishedPostsFound", "No published posts found.")} <Link href="/write" className="text-primary hover:underline">{t("ui.writeOneFirst", "Write one first")}</Link>.
                      </p>
                    ) : myPosts.map(post => {
                      const alreadyIn = selectedSeries.posts?.some(part => part.id === post.id);
                      return (
                        <button
                          key={post.id}
                          type="button"
                          disabled={alreadyIn || seriesActing !== null}
                          onClick={() => void addPostToSeries(post.id)}
                          className="w-full text-start p-3 rounded-xl border border-border transition-all hover:border-primary/40 disabled:opacity-50"
                        >
                          <p className="font-medium text-sm line-clamp-1">{post.title || t("ui.untitled", "(Untitled)")}</p>
                          {alreadyIn
                            ? <p className="text-xs text-muted-foreground mt-0.5">{t("ui.alreadyInThisSeries", "Already in this series")}</p>
                            : post.excerpt && <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{post.excerpt}</p>}
                        </button>
                      );
                    })}
                  </div>
                  <DialogFooter>
                    <Button variant="outline" onClick={() => setAddPostOpen(false)} className="rounded-xl">{t("common.cancel", "Cancel")}</Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>

              <Dialog open={reportOpen} onOpenChange={setReportOpen}>
                <DialogContent className="rounded-3xl sm:max-w-md">
                  <DialogHeader>
                    <DialogTitle>{t("ui.reportThisSeries", "Report this series")}</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="series-report-reason">{t("strikes.reason", "Reason")}</Label>
                      <select
                        id="series-report-reason"
                        value={reportReason}
                        onChange={e => setReportReason(e.target.value)}
                        className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                      >
                        <option value="spam">{t("ui.spam", "Spam")}</option>
                        <option value="harassment">{t("ui.harassment", "Harassment")}</option>
                        <option value="copyright">{t("ui.copyrightPlagiarism", "Copyright / plagiarism")}</option>
                        <option value="misinformation">{t("ui.misinformation", "Misinformation")}</option>
                        <option value="other">{t("profile.otherIdentity", "Other")}</option>
                      </select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="series-report-details">{t("ui.detailsOptional", "Details (optional)")}</Label>
                      <Textarea id="series-report-details" rows={4} maxLength={2000}
                        value={reportDetails} onChange={e => setReportDetails(e.target.value)} />
                    </div>
                  </div>
                  <DialogFooter>
                    <Button variant="outline" onClick={() => setReportOpen(false)} className="rounded-xl">{t("common.cancel", "Cancel")}</Button>
                    <Button onClick={() => void submitReport()} disabled={reportSending} className="rounded-xl">
                      {reportSending && <Loader2 className="w-4 h-4 me-2 animate-spin" />}
                      {t("ui.sendReport", "Send report")}
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </>
          ) : <div className="h-28 rounded-2xl bg-muted animate-pulse" />}
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout>
      <div className="max-w-3xl mx-auto pb-20 space-y-6">
        <BackButton />
        <div className="pt-4 flex items-center justify-between">
          <div>
            <h1 className="flex flex-wrap items-center gap-2 text-2xl font-bold leading-tight sm:text-3xl">
              <Library className="w-7 h-7 text-primary" />
              {t('series.title', 'Content Series')}
            </h1>
            <p className="text-muted-foreground text-sm mt-1">{t('series.subtitle', 'Group posts into ordered series for your readers')}</p>
          </div>
          <Button onClick={() => setShowCreate(true)} className="rounded-xl">
            <Plus className="w-4 h-4 me-2" /> {t('series.new', 'New Series')}
          </Button>
        </div>

        {loading && (
          <div className="space-y-3">
            {[1,2,3].map(i => <div key={i} className="h-28 bg-muted animate-pulse rounded-2xl" />)}
          </div>
        )}

        {!loading && listError && <p role="alert" className="text-destructive">{listError}</p>}
        {!loading && !listError && seriesList.length === 0 && (
          <div className="text-center py-20 text-muted-foreground">
            <BookOpen className="w-12 h-12 mx-auto mb-4 opacity-30" />
            <p className="text-lg font-medium">{t('series.empty', 'No series yet')}</p>
            <p className="text-sm">{t('series.emptyDesc', 'Create a series to organize multi-part stories or tutorials')}</p>
            <Button className="mt-4 rounded-xl" onClick={() => setShowCreate(true)}>
              <Plus className="w-4 h-4 me-2" /> {t('series.start', 'Start a series')}
            </Button>
          </div>
        )}

        <div className="space-y-3">
          {seriesList.map(s => (
            <Card key={s.id} className="rounded-2xl border-border/60 hover:shadow-md transition-shadow">
              <CardContent className="p-5 flex items-start gap-4">
                {s.coverImage && (
                  <img src={s.coverImage} alt={s.title} className="w-16 h-16 rounded-xl object-cover flex-shrink-0" />
                )}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <Link href={`/series/${s.id}`} className="font-semibold text-base truncate hover:underline">{s.title}</Link>
                    {s.postCount !== undefined && (
                      <span className="text-xs text-muted-foreground">{s.postCount} {t('series.parts', 'parts')}</span>
                    )}
                  </div>
                  {s.description && <p className="text-sm text-muted-foreground line-clamp-2">{s.description}</p>}
                  <p className="text-xs text-muted-foreground mt-2"><Timestamp value={s.createdAt} mode="date" /></p>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => openEdit(s)}
                  aria-label={`${t('common.edit', 'Edit')}: ${s.title}`}
                  className="min-h-11 min-w-11 flex-shrink-0"
                >
                  <Pencil className="w-4 h-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => handleDelete(s.id)}
                  aria-label={`${t('common.delete', 'Delete')}: ${s.title}`}
                  className="min-h-11 min-w-11 text-destructive hover:bg-destructive/10 flex-shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>

        <SeriesDiscovery />
        {editDialog}

        <Dialog open={showCreate} onOpenChange={setShowCreate}>
          <DialogContent className="rounded-3xl">
            <DialogHeader>
              <DialogTitle>{t('series.new', 'New Series')}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label>{t('series.titleLabel', 'Title')}</Label>
                <Input
                  placeholder={t('series.titlePlaceholder', 'e.g. The Dragon Chronicles')}
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                  className="rounded-xl"
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t('series.description', 'Description')}</Label>
                <Textarea
                  placeholder={t('series.descriptionPlaceholder', 'Briefly describe this series...')}
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                  className="rounded-xl resize-none"
                  rows={3}
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowCreate(false)} className="rounded-xl">{t("common.cancel", "Cancel")}</Button>
              <Button onClick={handleCreate} disabled={saving} className="rounded-xl">
                {saving ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Plus className="w-4 h-4 me-2" />}
                {t('series.create', 'Create Series')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </AppLayout>
  );
}
