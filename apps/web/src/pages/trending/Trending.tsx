import { useState, useEffect, useCallback } from 'react';
import { AppLayout } from '@/components/layout/AppLayout';
import { PostCard } from '@/components/post/PostCard';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Flame, TrendingUp } from 'lucide-react';
import { getStoredToken, apiFetch, getApiErrorMessage } from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { useT } from '@/lib/i18n';
import { appendPage } from '@/lib/composerValidation';

const TRENDING_PAGE = 20;

export default function Trending() {
  const [posts, setPosts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [blockedAuthorIds, setBlockedAuthorIds] = useState<ReadonlySet<number>>(new Set());
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const { user } = useAuthStore();
  const t = useT();

  const fetchTrending = useCallback(async (nextPage = 1) => {
    const isFirstPage = nextPage === 1;
    if (isFirstPage) { setLoading(true); setLoadError(null); }
    else { setLoadingMore(true); setLoadMoreError(null); }
    try {
      const token = getStoredToken();
      const res = await apiFetch(`/api/feed/trending?limit=${TRENDING_PAGE}&page=${nextPage}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load trending posts.'));
      const data = await res.json() as { posts?: unknown; hasMore?: boolean };
      if (!Array.isArray(data.posts)) throw new Error('Trending returned an invalid response.');
      // Viewer state (isLiked / viewerReaction / isSaved) rides on each
      // post into PostCard untouched, so hearts/bookmarks reflect the
      // signed-in viewer. (API contract: trending must enrich with the
      // viewer, not anonymously — see Part A note.)
      const rows = data.posts as any[];
      if (isFirstPage) setPosts(rows);
      else setPosts(current => appendPage(current, rows).rows);
      setPage(nextPage);
      setHasMore(Boolean(data.hasMore));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not load trending posts.';
      // A failed later page keeps the posts already on screen.
      if (isFirstPage) { setPosts([]); setLoadError(message); }
      else setLoadMoreError(message);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  // Refetch when the signed-in viewer changes so like-state is never
  // another viewer's (or a signed-out) state.
  useEffect(() => { void fetchTrending(); }, [fetchTrending, user?.id]);

  useEffect(() => {
    const hideBlockedAuthor = (event: Event) => {
      const { authorId } = (event as CustomEvent<{ authorId: number }>).detail ?? {};
      if (authorId == null) return;
      setBlockedAuthorIds(current => new Set(current).add(authorId));
    };
    window.addEventListener('quillhive:author-blocked', hideBlockedAuthor);
    return () => window.removeEventListener('quillhive:author-blocked', hideBlockedAuthor);
  }, []);

  const visiblePosts = posts.filter(post => !blockedAuthorIds.has(post.authorId ?? post.author?.id));

  return (
    <AppLayout>
      <div className="max-w-2xl mx-auto space-y-6">
        <div className="flex items-center gap-3 pt-4">
          <div className="w-10 h-10 rounded-xl bg-orange-500/10 flex items-center justify-center">
            <Flame className="w-5 h-5 text-orange-500" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-foreground">{t('trending.title')}</h1>
            <p className="text-sm text-muted-foreground">{t('trending.subtitle')}</p>
          </div>
        </div>

        {loading && (
          <div className="space-y-4">
            {[1, 2, 3, 4].map(i => (
              <div key={i} className="bg-card border border-border/50 rounded-2xl p-5 space-y-4">
                <div className="flex items-center gap-3">
                  <Skeleton className="h-10 w-10 rounded-full" />
                  <div className="space-y-2">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                </div>
                <Skeleton className="h-24 w-full" />
              </div>
            ))}
          </div>
        )}

        {!loading && loadError && (
          <div className="flex flex-col items-center justify-center py-20 text-center" role="alert">
            <div className="w-16 h-16 rounded-2xl bg-destructive/10 flex items-center justify-center mb-4">
              <TrendingUp className="w-8 h-8 text-destructive" />
            </div>
            <h2 className="text-lg font-semibold mb-1">{t('trending.loadErrorTitle', "Couldn't load trending")}</h2>
            <p className="text-muted-foreground text-sm max-w-xs">{loadError}</p>
            <Button type="button" variant="outline" className="mt-5 rounded-xl" onClick={() => void fetchTrending()}>
              {t('common.retry', 'Retry')}
            </Button>
          </div>
        )}

        {!loading && !loadError && visiblePosts.length === 0 && (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-16 h-16 rounded-2xl bg-muted flex items-center justify-center mb-4">
              <TrendingUp className="w-8 h-8 text-muted-foreground" />
            </div>
            <h2 className="text-lg font-semibold mb-1">{t('trending.noPostsTitle')}</h2>
            <p className="text-muted-foreground text-sm max-w-xs">
              {t('trending.noPostsDesc')}
            </p>
          </div>
        )}

        <div className="space-y-4">
          {visiblePosts.map((post, idx) => (
            <div key={post.id} className="relative">
              {idx < 3 && (
                <div className={`absolute -start-1 -top-1 z-10 w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold text-white shadow-md ${
                  idx === 0 ? 'bg-orange-500' : idx === 1 ? 'bg-orange-400' : 'bg-orange-300'
                }`}>
                  {idx + 1}
                </div>
              )}
              <PostCard post={post} />
            </div>
          ))}
        </div>
        {visiblePosts.length > 0 && hasMore && (
          <div className="pb-8 text-center">
            <Button variant="outline" className="rounded-lg" disabled={loadingMore}
              onClick={() => void fetchTrending(page + 1)}>
              {loadingMore ? 'Loading…' : 'Load more'}
            </Button>
            {loadMoreError && (
              <p className="mt-2 text-xs text-destructive" role="alert">
                {loadMoreError} Your place is kept — try again.
              </p>
            )}
          </div>
        )}
      </div>
    </AppLayout>
  );
}
