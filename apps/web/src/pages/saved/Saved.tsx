import { useState, useEffect, useMemo } from 'react';
import { AppLayout } from '@/components/layout/AppLayout';
import { PostCard } from '@/components/post/PostCard';
import { Skeleton } from '@/components/ui/skeleton';
import { Bookmark, Inbox, ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import { apiUrl, getStoredToken, apiFetch } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { filterSavedPosts, savedPostTypes, SAVED_SORTS, type SavedSort } from '@/lib/savedPosts';

export default function Saved() {
  const [posts, setPosts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [sort, setSort] = useState<SavedSort>('recently_saved');
  const [retryCount, setRetryCount] = useState(0);
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [knownTypes, setKnownTypes] = useState<string[]>([]);

  // Search/filter/sort run server-side (q/type/sort on
  // /api/users/me/saved) so they cover the whole library, not one page.
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);
  useEffect(() => { setPage(1); }, [debouncedQuery, typeFilter, sort]);
  const token = getStoredToken();
  const t = useT();

  useEffect(() => {
    let active = true;
    let latestRequest = 0;
    const fetchSaved = async () => {
      const requestId = ++latestRequest;
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams({ page: String(page), limit: '20', sort });
        if (debouncedQuery) params.set('q', debouncedQuery);
        if (typeFilter !== 'all') params.set('type', typeFilter);
        const res = await apiFetch(`/api/users/me/saved?${params.toString()}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not load saved posts');
        const nextPosts = Array.isArray(data.posts) ? data.posts : [];
        if (!active || requestId !== latestRequest) return;
        setPosts(nextPosts);
        setKnownTypes(current => [...new Set([...current, ...savedPostTypes(nextPosts)])].sort());
        setTotal(Number(data.total) || 0);
        setHasMore(Boolean(data.hasMore));
        if (nextPosts.length === 0 && page > 1) setPage(current => Math.max(1, current - 1));
      } catch {
        if (!active || requestId !== latestRequest) return;
        setPosts([]);
        setError('Could not load saved posts. Please try again.');
      } finally {
        if (active && requestId === latestRequest) setLoading(false);
      }
    };
    void fetchSaved();
    const refreshSaved = () => void fetchSaved();
    window.addEventListener('quillhive:saved-changed', refreshSaved);
    return () => {
      active = false;
      window.removeEventListener('quillhive:saved-changed', refreshSaved);
    };
  }, [page, token, retryCount, debouncedQuery, typeFilter, sort]);

  const availableTypes = knownTypes;
  // Server already searched/filtered/sorted; client pass only narrows
  // instantly while typing, before the debounced request lands.
  const visiblePosts = useMemo(
    () => filterSavedPosts(posts, { query, type: typeFilter, sort }),
    [posts, query, typeFilter, sort],
  );
  const filtering = query.trim() !== '' || typeFilter !== 'all';
  const sortLabels: Record<SavedSort, string> = {
    recently_saved: t('saved.sortRecentlySaved', 'Recently saved'),
    newest: t('saved.sortNewest', 'Newest first'),
    oldest: t('saved.sortOldest', 'Oldest first'),
    most_liked: t('saved.sortMostLiked', 'Most liked'),
    most_commented: t('saved.sortMostCommented', 'Most commented'),
  };

  return (
    <AppLayout>
      <div className="max-w-2xl mx-auto px-4 md:px-0 space-y-6">
        <div className="flex items-center gap-3 pt-4">
          <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
            <Bookmark className="w-5 h-5 text-primary" />
          </div>
          <div>
            <h1 className="text-2xl font-serif font-bold text-foreground">{t('saved.title')}</h1>
            <p className="text-sm text-muted-foreground">{t('saved.subtitle')} {total > 0 ? `· ${total}` : ''}</p>
          </div>
        </div>

        {(posts.length > 0 || filtering || sort !== 'recently_saved') && (
          <div className="space-y-2">
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t('saved.searchPlaceholder', 'Search saved posts…')}
                  aria-label={t('saved.searchLabel', 'Search saved posts')}
                  className="rounded-xl ps-9 pe-9"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    aria-label={t('saved.clearSearch', 'Clear search')}
                    className="absolute end-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              <select
                value={typeFilter}
                onChange={(event) => setTypeFilter(event.target.value)}
                aria-label={t('saved.filterType', 'Filter by type')}
                className="h-10 rounded-xl border border-input bg-background px-3 text-sm capitalize text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="all">{t('saved.allTypes', 'All types')}</option>
                {availableTypes.map((type) => (
                  <option key={type} value={type}>{type}</option>
                ))}
              </select>
              <select
                value={sort}
                onChange={(event) => setSort(event.target.value as SavedSort)}
                aria-label={t('saved.sortLabel', 'Sort saved posts')}
                className="h-10 rounded-xl border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {SAVED_SORTS.map((value) => (
                  <option key={value} value={value}>{sortLabels[value]}</option>
                ))}
              </select>
            </div>
            {(filtering || total > posts.length) && (
              <p className="text-xs text-muted-foreground">
                {t('saved.showingCount', 'Showing {{shown}} of {{loaded}} loaded', { shown: visiblePosts.length, loaded: posts.length })}
                {total > visiblePosts.length ? ` · ${t('saved.totalMatching', '{{count}} matching in total', { count: total })}` : ''}
              </p>
            )}
          </div>
        )}

        {loading && (
          <div className="space-y-4">
            {[1, 2, 3].map(i => (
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

        {!loading && posts.length === 0 && !filtering && (
          <div className="flex flex-col items-center justify-center py-20 text-center" role={error ? 'alert' : undefined}>
            <div className="w-16 h-16 rounded-2xl bg-muted flex items-center justify-center mb-4">
              <Inbox className="w-8 h-8 text-muted-foreground" />
            </div>
            <h2 className="text-lg font-semibold mb-1">{error || t('saved.noPostsTitle')}</h2>
            <p className="text-muted-foreground text-sm max-w-xs">
              {error ? t('saved.loadErrorDesc', 'Check your connection and try again.') : t('saved.noPostsDesc')}
            </p>
            {error && (
              <Button type="button" variant="outline" className="mt-5 rounded-xl" onClick={() => setRetryCount(count => count + 1)}>
                {t('common.retry', 'Retry')}
              </Button>
            )}
          </div>
        )}

        {!loading && !error && visiblePosts.length === 0 && (posts.length > 0 || filtering) && (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <Search className="w-8 h-8 text-muted-foreground mb-3" aria-hidden="true" />
            <h2 className="text-base font-semibold mb-1">{t('saved.noMatchesTitle', 'No saved posts match')}</h2>
            <p className="text-muted-foreground text-sm max-w-xs">{t('saved.noMatchesDesc', 'Try a different search or clear the type filter.')}</p>
            <Button type="button" variant="outline" size="sm" className="mt-4 rounded-xl" onClick={() => { setQuery(''); setTypeFilter('all'); }}>
              {t('saved.clearFilters', 'Clear search and filters')}
            </Button>
          </div>
        )}

        <div className="space-y-4">
          {visiblePosts.map(post => (
            <PostCard key={post.id} post={post} />
          ))}
        </div>

        {!loading && posts.length > 0 && (page > 1 || hasMore) && (
          <div className="flex items-center justify-center gap-3 pb-8">
            <button
              type="button"
              onClick={() => setPage(value => Math.max(1, value - 1))}
              disabled={page === 1}
              className="inline-flex items-center gap-1 rounded-xl border border-border px-3 py-2 text-sm disabled:opacity-40"
            >
              <ChevronLeft className="w-4 h-4" /> {t('common.previous', 'Previous')}
            </button>
            <span className="text-sm text-muted-foreground">{t('common.page', 'Page {{page}}', { page })}</span>
            <button
              type="button"
              onClick={() => setPage(value => value + 1)}
              disabled={!hasMore}
              className="inline-flex items-center gap-1 rounded-xl border border-border px-3 py-2 text-sm disabled:opacity-40"
            >
              {t('common.next', 'Next')} <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </AppLayout>
  );
}
