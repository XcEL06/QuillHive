import { useEffect, useState } from 'react';
import { BackButton } from "@/components/ui/BackButton";
import { AppLayout } from '@/components/layout/AppLayout';
import { useGetPosts, useCreatePost } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/store/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import { ImageUploadField } from '@/components/media/ImageUploadField';
import { Timestamp } from '@/lib/postTimestamp';
import { apiFetch, mediaThumb } from '@/lib/api';
import { AiBadge, resolveIsAi } from '@/components/trust/AiBadge';
import { ReportDialog } from '@/components/report/ReportDialog';
import {
  Upload, Heart, ExternalLink, Image as ImageIcon, Trash2, X, Loader2, ImageOff, Filter
} from 'lucide-react';
import type { Post } from '@workspace/api-client-react';
import { useT } from "@/lib/i18n";
import { ReactionPicker, useHoldToOpenPicker } from '@/components/post/ReactionPicker';
import { isReactionType, optimisticReaction, optimisticReactionCounts, reactionEmoji, type ReactionType } from '@/components/post/reactions';
import { shouldShowQueryError, shouldShowQueryLoading } from '@/lib/queryState';

export default function Gallery() {
  const t = useT();
  const { user } = useAuthStore();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [typeFilter, setTypeFilter] = useState<string>('artwork');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [viewPost, setViewPost] = useState<Post | null>(null);

  const [form, setForm] = useState({ title: '', description: '', imageUrl: '', externalLink: '' });
  const [deleting, setDeleting] = useState(false);

  const deleteGalleryPost = async (postId: number) => {
    if (deleting || !window.confirm(t("ui.deleteThisGalleryPostPermanentlyThis", "Delete this gallery post permanently? This cannot be undone."))) return;
    setDeleting(true);
    try {
      const response = await apiFetch(`/api/posts/${postId}`, { method: 'DELETE' });
      if (!response.ok) throw new Error('Could not delete gallery post');
      toast({ title: t("ui.galleryPostDeleted", "Gallery post deleted") });
      setViewPost(null);
      void queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
    } catch {
      toast({ title: t("ui.couldNotDeleteGalleryPost", "Could not delete gallery post"), variant: 'destructive' });
    } finally {
      setDeleting(false);
    }
  };

  const [page, setPage] = useState(1);
  const [accumulated, setAccumulated] = useState<Post[]>([]);
  const { data, isLoading, isError, isFetching, refetch } = useGetPosts({ type: typeFilter as any, limit: 24, page });
  useEffect(() => { setPage(1); setAccumulated([]); }, [typeFilter]);
  useEffect(() => {
    if (!data?.posts) return;
    setAccumulated((prev) => {
      const seen = new Set(prev.map((p) => p.id));
      return [...prev, ...data.posts.filter((p: Post) => !seen.has(p.id))];
    });
  }, [data]);

  const { mutate: createPost, isPending: isUploading } = useCreatePost({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
        toast({ title: t("ui.uploaded", "Uploaded!"), description: t("ui.yourArtworkIsNowInThe", "Your artwork is now in the gallery.") });
        setUploadOpen(false);
        setForm({ title: '', description: '', imageUrl: '', externalLink: '' });
      },
      onError: (error: Error) => toast({ title: t("upload.uploadFailed", "Upload failed"), description: error?.message || 'Please try again.', variant: 'destructive' })
    }
  });

  // Reaction state for the open artwork. The old mutation only
  // invalidated the list query, so the dialog heart and count never
  // moved and a failure was silent.
  const [viewerReaction, setViewerReaction] = useState<ReactionType | null>(null);
  const [reactionCounts, setReactionCounts] = useState<Partial<Record<ReactionType, number>> | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [liking, setLiking] = useState(false);
  const holdPicker = useHoldToOpenPicker(setPickerOpen);
  useEffect(() => {
    const raw = viewPost as (Post & { viewerReaction?: string | null; reactionCounts?: Partial<Record<ReactionType, number>> | null }) | null;
    setViewerReaction(isReactionType(raw?.viewerReaction) ? raw.viewerReaction : raw?.isLiked ? 'like' : null);
    setReactionCounts(raw?.reactionCounts ?? null);
    setPickerOpen(false);
  }, [viewPost?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleLike = async (requested?: ReactionType) => {
    if (!viewPost || liking) return;
    if (!user) {
      toast({ title: t('post.signInToLike', 'Sign in to like posts'), variant: 'destructive' });
      return;
    }
    const postId = viewPost.id;
    const previousReaction = viewerReaction;
    const previousCount = Number(viewPost.likesCount ?? 0);
    const previousCounts = reactionCounts;
    const next = optimisticReaction(previousReaction, previousCount, requested);
    const applyLocal = (reaction: ReactionType | null, count: number) => {
      setViewerReaction(reaction);
      setViewPost(current => current && current.id === postId
        ? { ...current, isLiked: reaction !== null, likesCount: count } as Post
        : current);
      setAccumulated(current => current.map(post => post.id === postId
        ? { ...post, isLiked: reaction !== null, likesCount: count } as Post
        : post));
    };
    applyLocal(next.reaction, next.count);
    setReactionCounts(optimisticReactionCounts(previousCounts, previousReaction, requested));
    setLiking(true);
    try {
      const res = await apiFetch(`/api/posts/${postId}/like`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requested ? { reactionType: requested } : {}),
      });
      const result = await res.json().catch(() => null) as {
        liked?: boolean; likesCount?: number; reactionType?: string | null;
        reactionCounts?: Partial<Record<ReactionType, number>>; error?: string;
      } | null;
      if (!res.ok || !result) throw new Error(result?.error || 'Could not like post');
      applyLocal(
        isReactionType(result.reactionType) ? result.reactionType : null,
        Number(result.likesCount ?? next.count),
      );
      if (result.reactionCounts) setReactionCounts(result.reactionCounts);
      void queryClient.invalidateQueries({ queryKey: ['/api/posts'] });
    } catch {
      applyLocal(previousReaction, previousCount);
      setReactionCounts(previousCounts);
      toast({ title: t('post.couldNotLike', 'Could not like post'), variant: 'destructive' });
    } finally {
      setLiking(false);
    }
  };

  const handleUpload = () => {
    if (!form.imageUrl) {
      toast({ title: t("ui.imageRequired", "Image required"), variant: 'destructive' });
      return;
    }
    createPost({
      data: {
        title: form.title || null,
        content: form.description || '<p>Artwork</p>',
        excerpt: form.description || null,
        type: typeFilter as any,
        imageUrl: form.imageUrl,
        externalUrl: form.externalLink.trim()
          ? (/^https?:\/\//i.test(form.externalLink.trim()) ? form.externalLink.trim() : `https://${form.externalLink.trim()}`)
          : null,
        tags: ['gallery'],
        isPublished: true,
      }
    });
  };

  // Blank text-only tiles don't belong in a visual gallery.
  const galleryPosts = accumulated.filter((p) => Boolean(p.imageUrl));
  const hasMore = Boolean((data as { hasMore?: boolean } | undefined)?.hasMore);

  return (
    <AppLayout>
      <div className="max-w-6xl mx-auto py-4">
        <BackButton fallback="/" />
        <div className="flex items-center justify-between mb-8">
          <div>
            <h1 className="text-2xl font-bold leading-tight sm:text-3xl">{t("nav.gallery", "Gallery")}</h1>
            <p className="text-muted-foreground mt-1">{t("ui.artworkPhotosAndVisualStoriesFrom", "Artwork, photos, and visual stories from the community")}</p>
          </div>
          <Button onClick={() => setUploadOpen(true)} className="rounded-xl bg-primary text-primary-foreground gap-2">
            <Upload className="w-4 h-4" /> {t("nav.upload", "Upload")}
          </Button>
        </div>

        {/* Filter Bar */}
        <div className="flex items-center gap-2 mb-6 overflow-x-auto pb-2">
          <Filter className="w-4 h-4 text-muted-foreground shrink-0" />
          {['artwork', 'story', 'poem', 'novel', 'post'].map(t => (
            <button
              key={t}
              onClick={() => setTypeFilter(t)}
              className={`px-4 py-1.5 rounded-full text-sm font-medium border transition-all shrink-0 ${typeFilter === t ? 'bg-primary text-primary-foreground border-primary' : 'bg-card border-border/60 text-muted-foreground hover:border-primary/40'}`}
            >
              {t.charAt(0).toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>

        {/* Gallery Grid */}
        {shouldShowQueryError({ isError, isFetching, isLoading, hasData: galleryPosts.length > 0 }) ? (
          <div className="text-center py-24 bg-muted/20 rounded-3xl border border-dashed border-border" role="alert">
            <ImageOff className="w-16 h-16 mx-auto mb-4 text-destructive/60" />
            <h3 className="text-xl font-medium mb-2">{t("ui.couldnTLoadTheGallery", "Couldn't load the gallery")}</h3>
            <p className="text-muted-foreground mb-6">{t("ui.thisIsALoadingProblemNot_c401a9", "This is a loading problem, not an empty gallery. Please try again.")}</p>
            <Button onClick={() => void refetch()} className="rounded-xl">{t("common.retry", "Retry")}</Button>
          </div>
        ) : shouldShowQueryLoading({ isLoading, isFetching, hasData: galleryPosts.length > 0 }) ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="aspect-square rounded-2xl" />
            ))}
          </div>
        ) : galleryPosts.length === 0 ? (
          <div className="text-center py-24 bg-muted/20 rounded-3xl border border-dashed border-border">
            <ImageOff className="w-16 h-16 mx-auto mb-4 text-muted-foreground/30" />
            <h3 className="text-xl font-medium mb-2">{t("ui.galleryIsEmpty", "Gallery is empty")}</h3>
            <p className="text-muted-foreground mb-6">{t("ui.beTheFirstToUploadArtwork", "Be the first to upload artwork to the community gallery.")}</p>
            <Button onClick={() => setUploadOpen(true)} className="rounded-xl">
              <Upload className="w-4 h-4 me-2" /> {t("ui.uploadArtwork", "Upload Artwork")}
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
            {galleryPosts.map(post => (
              <button
                key={post.id}
                onClick={() => setViewPost(post)}
                className="group relative aspect-square rounded-2xl overflow-hidden bg-muted border border-border/40 hover:border-primary/40 transition-all hover:shadow-lg"
              >
                {post.imageUrl ? (
                  <img src={mediaThumb(post.imageUrl, 400)} alt={post.title || ''} loading="lazy" decoding="async" className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center">
                    <ImageIcon className="w-10 h-10 text-muted-foreground/30" />
                  </div>
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                  <div className="absolute bottom-0 start-0 end-0 p-3">
                    <p className="text-white text-sm font-medium truncate">{post.title || t("common.untitled", "Untitled")}</p>
                    <div className="flex items-center gap-2 mt-1">
                      <Avatar className="w-5 h-5 border border-white/30">
                        <AvatarImage src={post.author.avatarUrl || ''} />
                        <AvatarFallback className="text-[8px]">{post.author.displayName[0]}</AvatarFallback>
                      </Avatar>
                      <span className="flex items-center gap-1 text-white/80 text-xs">{post.author.displayName}<AiBadge isAi={resolveIsAi(post as never, post.author as never)} /></span>
                      <span className="ms-auto text-white/80 text-xs flex items-center gap-1">
                        <Heart className="w-3 h-3" />{post.likesCount}
                      </span>
                    </div>
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
        {galleryPosts.length > 0 && hasMore && (
          <div className="py-8 text-center">
            <Button variant="outline" className="rounded-xl" disabled={isFetching} onClick={() => setPage((p) => p + 1)}>
              {isFetching ? t("settings.loading", "Loading…") : t("common.loadMore", "Load more")}
            </Button>
            {shouldShowQueryError({ isError, isFetching }) && <p className="mt-2 text-xs text-destructive" role="alert">{t("ui.couldnTLoadMoreYourPlace", "Couldn't load more. Your place is kept, try again.")}</p>}
          </div>
        )}
      </div>

      {/* Upload Dialog */}
      <Dialog open={uploadOpen} onOpenChange={setUploadOpen}>
        <DialogContent className="sm:max-w-lg rounded-3xl border-border/50">
          <DialogHeader>
            <DialogTitle className="text-xl flex items-center gap-2">
              <Upload className="w-5 h-5 text-primary" /> {t("ui.uploadToGallery", "Upload to Gallery")}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <ImageUploadField value={form.imageUrl} onChange={imageUrl => setForm(f => ({ ...f, imageUrl }))} category="gallery" label={t("ui.chooseArtworkImage", "Choose artwork image")} previewClassName="aspect-video" />
            <div>
              <Label>{t("cv.entryTitle", "Title")}</Label>
              <Input value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))}
                placeholder={t("ui.nameYourPiece", "Name your piece")} className="mt-1.5 rounded-xl" />
            </div>
            <div>
              <Label>{t("series.description", "Description")}</Label>
              <Textarea value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
                placeholder={t("ui.tellTheStoryBehindThisPiece", "Tell the story behind this piece...")} className="mt-1.5 rounded-xl resize-none" rows={3} />
            </div>
            <div>
              <Label>{t("ui.externalLink", "External Link")}</Label>
              <Input value={form.externalLink} onChange={e => setForm(f => ({ ...f, externalLink: e.target.value }))}
                placeholder={t("ui.linkToFullProjectPortfolioEtc", "Link to full project, portfolio, etc.")} className="mt-1.5 rounded-xl" />
            </div>
            <Button onClick={handleUpload} disabled={isUploading} className="w-full rounded-xl">
              {isUploading ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Upload className="w-4 h-4 me-2" />}
              {t("ui.uploadToGallery", "Upload to Gallery")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* View Post Dialog */}
      {viewPost && (
        <Dialog open={!!viewPost} onOpenChange={() => setViewPost(null)}>
          <DialogContent className="sm:max-w-3xl rounded-3xl border-border/50 p-0 overflow-hidden">
            <div className="flex flex-col md:flex-row max-h-[85vh]">
              <div className="flex-1 bg-black/90 flex items-center justify-center min-h-[300px] md:min-h-0">
                {viewPost.imageUrl ? (
                  <img src={viewPost.imageUrl} alt={viewPost.title || ''} className="max-w-full max-h-full object-contain" />
                ) : (
                  <ImageIcon className="w-16 h-16 text-white/20" />
                )}
              </div>
              <div className="md:w-80 shrink-0 flex flex-col">
                <div className="p-5 border-b border-border/50 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Avatar className="w-9 h-9">
                      <AvatarImage src={viewPost.author.avatarUrl || ''} />
                      <AvatarFallback>{viewPost.author.displayName[0]}</AvatarFallback>
                    </Avatar>
                    <div>
                      <p className="flex items-center gap-1.5 font-semibold text-sm">{viewPost.author.displayName}<AiBadge isAi={resolveIsAi(viewPost as never, viewPost.author as never)} /></p>
                      <p className="text-xs text-muted-foreground"><Timestamp value={viewPost.createdAt} /></p>
                    </div>
                  </div>
                  <button onClick={() => setViewPost(null)} className="text-muted-foreground hover:text-foreground">
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="flex-1 overflow-y-auto p-5 space-y-4">
                  {viewPost.title && <h2 className="text-xl font-bold">{viewPost.title}</h2>}
                  {viewPost.excerpt && <p className="text-muted-foreground text-sm">{viewPost.excerpt}</p>}
                  {viewPost.tags?.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {viewPost.tags.map(tag => (
                        <Badge key={tag} variant="outline" className="text-xs">#{tag}</Badge>
                      ))}
                    </div>
                  )}
                </div>
                <div className="p-4 border-t border-border/50 flex items-center gap-4">
                  <span className="relative inline-flex" {...holdPicker.containerHandlers}>
                    {pickerOpen && (
                      <ReactionPicker
                        current={viewerReaction}
                        onPick={(type) => { setPickerOpen(false); void toggleLike(type); }}
                        onClose={() => setPickerOpen(false)}
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => { if (!holdPicker.consumeHoldClick()) void toggleLike(); }}
                      {...holdPicker.buttonHandlers}
                      disabled={liking}
                      aria-pressed={viewerReaction !== null}
                      aria-haspopup="true"
                      aria-expanded={pickerOpen}
                      title={t('post.chooseReaction', 'Hold or hover for more reactions')}
                      className={`flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg px-2 text-[13px] font-medium tabular-nums transition-colors select-none [-webkit-touch-callout:none] ${viewerReaction ? 'text-rose-500' : 'text-muted-foreground hover:text-rose-500'}`}
                    >
                      {viewerReaction && viewerReaction !== 'like'
                        ? <span aria-hidden="true" className="text-base leading-none">{reactionEmoji(viewerReaction)}</span>
                        : <Heart className={`h-[17px] w-[17px] ${viewerReaction ? 'fill-current' : ''}`} strokeWidth={1.75} />}
                      {viewPost.likesCount}
                    </button>
                  </span>
                  {user?.id === (viewPost as { authorId?: number }).authorId || user?.id === viewPost.author.id ? (
                    <Button type="button" variant="ghost" size="sm" disabled={deleting} onClick={() => void deleteGalleryPost(viewPost.id)} className="gap-1.5 text-destructive hover:text-destructive" data-testid={`gallery-delete-${viewPost.id}`}>
                      <Trash2 className="h-4 w-4" /> {t("common.delete", "Delete")}
                    </Button>
                  ) : user ? (
                    <ReportDialog targetType="post" targetId={viewPost.id} label={t("profile.report", "Report")} className="h-8 rounded-lg px-2 text-xs" />
                  ) : null}
                  {viewPost.externalUrl && (
                    <a href={viewPost.externalUrl} target="_blank" rel="noopener noreferrer" className="ms-auto flex items-center gap-1.5 text-sm text-primary hover:underline">
                      <ExternalLink className="w-4 h-4" /> {t("ui.viewProject", "View Project")}
                    </a>
                  )}
                </div>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </AppLayout>
  );
}
