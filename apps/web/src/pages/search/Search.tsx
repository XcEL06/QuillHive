import { useState, useEffect, useCallback } from 'react';
import { AppLayout } from '@/components/layout/AppLayout';
import { usePageTitle } from '@/hooks/usePageTitle';
import { useGetPosts, useGetGroups } from '@workspace/api-client-react';
import { PostCard } from '@/components/post/PostCard';
import { PostCardSkeleton } from '@/components/skeletons';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Search as SearchIcon, Users, FileText, Hash, SlidersHorizontal, X, BookOpen, Library, Link2 } from 'lucide-react';
import { Link } from 'wouter';
import { getStoredToken, apiFetch } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { BackButton } from '@/components/ui/BackButton';
import { AiBadge, resolveIsAi } from '@/components/trust/AiBadge';
import { appendPage } from '@/lib/composerValidation';
import { shouldShowQueryError, shouldShowQueryLoading } from '@/lib/queryState';

const PAGE = 20;
const TABS = ['posts', 'people', 'groups', 'topics', 'library', 'series', 'chains'] as const;
type SearchTab = (typeof TABS)[number];

const COUNTRIES = ['United States', 'United Kingdom', 'Canada', 'Australia', 'Germany', 'France', 'India', 'Brazil', 'Japan', 'Nigeria'];
const CATEGORIES = ['developer', 'designer', 'writer', 'photographer', 'artist', 'musician', 'marketer', 'filmmaker'];

export default function Search() {
  usePageTitle('Search');
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.search).get('q') || '');
  const [tab, setTab] = useState<SearchTab>(() => {
    const value = new URLSearchParams(window.location.search).get('tab');
    return (TABS as readonly string[]).includes(value ?? '') ? value as SearchTab : 'posts';
  });
  const [showFilters, setShowFilters] = useState(false);
  const [skillFilter, setSkillFilter] = useState('');
  const [countryFilter, setCountryFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [serverPosts, setServerPosts] = useState<any[] | null>(null);
  const [serverPostsLoading, setServerPostsLoading] = useState(false);
  const [postsError, setPostsError] = useState(false);
  const [postsHasMore, setPostsHasMore] = useState(false);
  const [postsOffset, setPostsOffset] = useState(0);
  const [peopleError, setPeopleError] = useState(false);
  const [peoplePage, setPeoplePage] = useState(1);
  const [peopleHasMore, setPeopleHasMore] = useState(false);
  const [topics, setTopics] = useState<any[]>([]);
  const [topicsLoading, setTopicsLoading] = useState(false);
  const [topicsError, setTopicsError] = useState(false);
  const [topicsHasMore, setTopicsHasMore] = useState(false);
  const [topicsOffset, setTopicsOffset] = useState(0);
  const [groupsPage, setGroupsPage] = useState(1);
  const [extraGroups, setExtraGroups] = useState<any[]>([]);
  const [retryCount, setRetryCount] = useState(0);
  const token = getStoredToken();
  const t = useT();

  useEffect(() => {
    const timer = setTimeout(() => {
      const params = new URLSearchParams(window.location.search);
      if (query.trim()) params.set('q', query.trim()); else params.delete('q');
      if (tab === 'posts') params.delete('tab'); else params.set('tab', tab);
      window.history.replaceState({}, '', `${window.location.pathname}${params.toString() ? `?${params}` : ''}`);
    }, 300);
    return () => clearTimeout(timer);
  }, [query, tab]);

  const trimmed = query.trim();
  const queryTooShort = trimmed.length === 1;
  const { data: postsData, isLoading: postsLoading } = useGetPosts({ limit: PAGE });
  const { data: groupsData, isLoading: groupsLoading, isError: groupsError, isFetching: groupsFetching, refetch: refetchGroups } =
    useGetGroups({ search: trimmed.length >= 2 ? trimmed : undefined, page: groupsPage });

  useEffect(() => { setPostsOffset(0); setTopicsOffset(0); setPeoplePage(1); setGroupsPage(1); setExtraGroups([]); }, [trimmed, skillFilter, countryFilter, categoryFilter]);

  useEffect(() => {
    if (trimmed.length < 2) {
      setServerPosts(null);
      setPostsError(false);
      setPostsHasMore(false);
      return;
    }
    setServerPostsLoading(true);
    let cancelled = false;
    const timeout = setTimeout(async () => {
      try {
        const res = await apiFetch(
          `/api/search?q=${encodeURIComponent(trimmed)}&type=post&limit=${PAGE}&offset=${postsOffset}`,
          { headers: token ? { Authorization: `Bearer ${token}` } : {} },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (cancelled) return;
        const rows = Array.isArray(data?.posts) ? data.posts.map((h: any) => h?.post ?? h).filter(Boolean) : [];
        setServerPosts(current => postsOffset === 0 || !current ? rows : appendPage(current, rows).rows);
        setPostsHasMore(Boolean(data?.hasMore?.posts));
        setPostsError(false);
      } catch {
        if (!cancelled) setPostsError(true);
      } finally {
        if (!cancelled) setServerPostsLoading(false);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(timeout); };
  }, [trimmed, token, postsOffset, retryCount]);

  useEffect(() => {
    if (tab !== 'topics' || trimmed.length < 2) { setTopicsError(false); return; }
    setTopicsLoading(true);
    let cancelled = false;
    const timeout = setTimeout(async () => {
      try {
        const res = await apiFetch(
          `/api/search?q=${encodeURIComponent(trimmed)}&type=topic&limit=${PAGE}&offset=${topicsOffset}`,
          { headers: token ? { Authorization: `Bearer ${token}` } : {} },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (cancelled) return;
        const rows = Array.isArray(data?.topics) ? data.topics.filter(Boolean) : [];
        setTopics(current => topicsOffset === 0 ? rows : appendPage(current, rows).rows);
        setTopicsHasMore(Boolean(data?.hasMore?.topics));
        setTopicsError(false);
      } catch {
        if (!cancelled) setTopicsError(true);
      } finally {
        if (!cancelled) setTopicsLoading(false);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(timeout); };
  }, [tab, trimmed, token, topicsOffset, retryCount]);

  // Library / Series / Chains search through their own q endpoints.
  type ExtraTab = 'library' | 'series' | 'chains';
  const [extraRows, setExtraRows] = useState<Record<ExtraTab, any[]>>({ library: [], series: [], chains: [] });
  const [extraLoading, setExtraLoading] = useState(false);
  const [extraError, setExtraError] = useState(false);
  const [extraHasMore, setExtraHasMore] = useState(false);
  const [extraOffset, setExtraOffset] = useState(0);
  useEffect(() => { setExtraOffset(0); setExtraRows({ library: [], series: [], chains: [] }); }, [trimmed, tab]);

  useEffect(() => {
    if (!(['library', 'series', 'chains'] as string[]).includes(tab) || trimmed.length < 2) {
      setExtraError(false);
      return;
    }
    const extraTab = tab as ExtraTab;
    setExtraLoading(true);
    let cancelled = false;
    const timeout = setTimeout(async () => {
      try {
        const page = Math.floor(extraOffset / PAGE) + 1;
        const path = extraTab === 'library'
          ? `/api/library?q=${encodeURIComponent(trimmed)}&page=${page}&limit=${PAGE}`
          : extraTab === 'series'
            ? `/api/series/discover?q=${encodeURIComponent(trimmed)}&page=${page}&limit=${PAGE}`
            : `/api/chains?q=${encodeURIComponent(trimmed)}&offset=${extraOffset}&limit=${PAGE}`;
        const res = await apiFetch(path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (cancelled) return;
        const rows = (extraTab === 'library' ? data?.entries : extraTab === 'series' ? data?.series : data?.chains) ?? [];
        const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
        setExtraRows(current => ({
          ...current,
          [extraTab]: extraOffset === 0 ? list : appendPage(current[extraTab], list).rows,
        }));
        setExtraHasMore(
          typeof data?.hasMore === 'boolean'
            ? data.hasMore
            : typeof data?.total === 'number'
              ? extraOffset + list.length < data.total
              : list.length === PAGE,
        );
        setExtraError(false);
      } catch {
        if (!cancelled) setExtraError(true);
      } finally {
        if (!cancelled) setExtraLoading(false);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(timeout); };
  }, [tab, trimmed, token, extraOffset, retryCount]);

  const filteredPosts = trimmed.length >= 2
    ? (Array.isArray(serverPosts) ? serverPosts : [])
    : (Array.isArray(postsData?.posts) ? postsData.posts : []);

  const searchPeople = useCallback(async () => {
    if (!query && !skillFilter && !countryFilter && !categoryFilter) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    try {
      const params = new URLSearchParams();
      params.set('page', String(peoplePage));
      params.set('limit', String(PAGE));
      if (query) params.set('q', query);
      if (skillFilter) params.set('skills', skillFilter);
      if (countryFilter) params.set('country', countryFilter);
      if (categoryFilter) params.set('category', categoryFilter);
      const res = await apiFetch(`/api/users/search?${params.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const rows = (Array.isArray(data) ? data : []).filter(Boolean);
      setSearchResults(current => peoplePage === 1 ? rows : appendPage(current, rows).rows);
      setPeopleHasMore(res.headers.get('X-Has-More') === 'true' || rows.length === PAGE);
      setPeopleError(false);
    } catch {
      setPeopleError(true);
    } finally {
      setSearching(false);
    }
  }, [query, skillFilter, countryFilter, categoryFilter, token, peoplePage, retryCount]);

  useEffect(() => {
    if (tab === 'people') {
      const timeout = setTimeout(searchPeople, 300);
      return () => clearTimeout(timeout);
    }
  }, [tab, searchPeople]);

  useEffect(() => {
    if (Array.isArray(groupsData?.groups)) {
      setExtraGroups(current => appendPage(current, groupsData.groups as any[]).rows);
    }
  }, [groupsData, groupsPage]);
  const groupRows = extraGroups.length > 0
    ? extraGroups
    : (Array.isArray(groupsData?.groups) ? groupsData.groups : []);
  const groupsHasMore = Array.isArray(groupsData?.groups) && groupsData.groups.length === PAGE;

  const hasFilters = skillFilter || countryFilter || categoryFilter;

  const clearFilters = () => {
    setSkillFilter('');
    setCountryFilter('');
    setCategoryFilter('');
  };

  return (
    <AppLayout>
      <div className="max-w-3xl mx-auto py-4">
        <BackButton />
        <h1 className="mb-4 text-2xl font-bold leading-tight sm:text-3xl">{t('search.title')}</h1>

        <div className="relative mb-4">
          <SearchIcon className="w-5 h-5 absolute start-4 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t('search.placeholder')}
            className="ps-12 pe-12 rounded-2xl h-12 text-base bg-card border-border/60 focus:border-primary/50"
            autoFocus
          />
          {tab === 'people' && (
            <button
              onClick={() => setShowFilters(s => !s)}
              className={`absolute end-3 top-1/2 -translate-y-1/2 p-1.5 rounded-lg transition-colors ${
                showFilters || hasFilters ? 'text-primary bg-primary/10' : 'text-muted-foreground hover:text-primary hover:bg-primary/10'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" />
            </button>
          )}
        </div>

        {tab === 'people' && showFilters && (
          <div className="bg-card border border-border/60 rounded-2xl p-4 mb-4 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-sm">{t('search.filterCreators')}</h3>
              {hasFilters && (
                <button onClick={clearFilters} className="text-xs text-muted-foreground hover:text-destructive flex items-center gap-1">
                  <X className="w-3 h-3" /> {t('search.clearFilters')}
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-xs text-muted-foreground mb-1.5 block">{t('search.skillsLabel')}</label>
                <Input
                  value={skillFilter}
                  onChange={e => setSkillFilter(e.target.value)}
                  placeholder={t('search.skillsPlaceholder')}
                  className="rounded-xl h-9 text-sm bg-background"
                />
              </div>
              <div>
                <label className="text-xs text-muted-foreground mb-1.5 block">{t('search.countryLabel')}</label>
                <select
                  value={countryFilter}
                  onChange={e => setCountryFilter(e.target.value)}
                  className="min-h-11 w-full rounded-xl border border-input bg-background px-3 text-base text-foreground focus:outline-none focus:ring-2 focus:ring-ring sm:min-h-9 sm:text-sm"
                >
                  <option value="">{t('search.anyCountry')}</option>
                  {COUNTRIES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs text-muted-foreground mb-1.5 block">{t('search.categoryLabel')}</label>
                <select
                  value={categoryFilter}
                  onChange={e => setCategoryFilter(e.target.value)}
                  className="min-h-11 w-full rounded-xl border border-input bg-background px-3 text-base text-foreground focus:outline-none focus:ring-2 focus:ring-ring sm:min-h-9 sm:text-sm"
                >
                  <option value="">{t('search.anyCategory')}</option>
                  {CATEGORIES.map(c => <option key={c} value={c} className="capitalize">{c}</option>)}
                </select>
              </div>
            </div>

            {hasFilters && (
              <div className="flex flex-wrap gap-2">
                {skillFilter && (
                  <Badge variant="secondary" className="gap-1 pe-1">
                    {t('search.skillsLabel')}: {skillFilter}
                    <button onClick={() => setSkillFilter('')} className="ms-1 hover:text-destructive"><X className="w-3 h-3" /></button>
                  </Badge>
                )}
                {countryFilter && (
                  <Badge variant="secondary" className="gap-1 pe-1">
                    {t('search.countryLabel')}: {countryFilter}
                    <button onClick={() => setCountryFilter('')} className="ms-1 hover:text-destructive"><X className="w-3 h-3" /></button>
                  </Badge>
                )}
                {categoryFilter && (
                  <Badge variant="secondary" className="gap-1 pe-1 capitalize">
                    {t('search.categoryLabel')}: {categoryFilter}
                    <button onClick={() => setCategoryFilter('')} className="ms-1 hover:text-destructive"><X className="w-3 h-3" /></button>
                  </Badge>
                )}
              </div>
            )}
          </div>
        )}

        <Tabs value={tab} onValueChange={(value) => setTab(value as SearchTab)}>
          <TabsList className="w-full grid grid-cols-4 sm:grid-cols-7 mb-6 bg-muted/50 rounded-xl p-1 h-auto">
            <TabsTrigger value="posts" className="rounded-lg gap-2 data-[state=active]:bg-background data-[state=active]:shadow-sm">
              <FileText className="w-4 h-4" /> {t('search.tabPosts')}
            </TabsTrigger>
            <TabsTrigger value="people" className="rounded-lg gap-2 data-[state=active]:bg-background data-[state=active]:shadow-sm">
              <Users className="w-4 h-4" /> {t('search.tabPeople')}
            </TabsTrigger>
            <TabsTrigger value="groups" className="rounded-lg gap-2 data-[state=active]:bg-background data-[state=active]:shadow-sm">
              <Hash className="w-4 h-4" /> {t('search.tabGroups')}
            </TabsTrigger>
            <TabsTrigger value="topics" className="rounded-lg gap-2 data-[state=active]:bg-background data-[state=active]:shadow-sm">
              <Hash className="w-4 h-4" /> {t("common.topics", "Topics")}
            </TabsTrigger>
            <TabsTrigger value="library" className="rounded-lg gap-2 data-[state=active]:bg-background data-[state=active]:shadow-sm">
              <Library className="w-4 h-4" /> {t("nav.library", "Library")}
            </TabsTrigger>
            <TabsTrigger value="series" className="rounded-lg gap-2 data-[state=active]:bg-background data-[state=active]:shadow-sm">
              <BookOpen className="w-4 h-4" /> {t("nav.series", "Series")}
            </TabsTrigger>
            <TabsTrigger value="chains" className="rounded-lg gap-2 data-[state=active]:bg-background data-[state=active]:shadow-sm">
              <Link2 className="w-4 h-4" /> {t("nav.chains", "Chains")}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="posts">
            {queryTooShort && (
              <p className="py-10 text-center text-sm text-muted-foreground">{t("ui.typeAtLeast2CharactersTo", "Type at least 2 characters to search.")}</p>
            )}
            {postsError && filteredPosts.length === 0 && !serverPostsLoading && (
              <div className="py-14 text-center" role="alert">
                <p className="font-medium">{t("ui.searchCouldNotBeLoaded", "Search could not be loaded.")}</p>
                <Button variant="outline" size="sm" className="mt-4 rounded-lg" onClick={() => setRetryCount(c => c + 1)}>{t("common.retry", "Retry")}</Button>
              </div>
            )}
            {(trimmed.length >= 2 ? serverPostsLoading && filteredPosts.length === 0 : postsLoading) && Array.from({ length: 3 }).map((_, i) => <PostCardSkeleton key={i} />)}
            {!queryTooShort && !postsError && !(trimmed.length >= 2 ? serverPostsLoading : postsLoading) && filteredPosts.length === 0 && (
              <div className="text-center py-16 text-muted-foreground">
                <FileText className="w-12 h-12 mx-auto mb-3 opacity-30" />
                <p className="text-lg font-medium">{t('search.noPostsFound')}</p>
                <p className="text-sm mt-1">{t('search.tryDifferentTerm')}</p>
              </div>
            )}
            {filteredPosts.map(post => <PostCard key={post.id} post={post} feedStyle="row" />)}
            {trimmed.length >= 2 && postsHasMore && (
              <div className="py-4 text-center">
                <Button variant="outline" size="sm" className="rounded-lg" disabled={serverPostsLoading}
                  onClick={() => setPostsOffset(o => o + PAGE)}>
                  {serverPostsLoading ? t("settings.loading", "Loading…") : t("ui.loadMorePosts", "Load more posts")}
                </Button>
                {postsError && <p className="mt-2 text-xs text-destructive">{t("ui.thatPageFailedTryAgain", "That page failed, try again.")}</p>}
              </div>
            )}
          </TabsContent>

          <TabsContent value="people" className="space-y-3">
            {searching && Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="flex items-center gap-4 p-4 bg-card rounded-2xl border border-border/50">
                <Skeleton className="w-12 h-12 rounded-full" />
                <div className="space-y-2"><Skeleton className="h-4 w-32" /><Skeleton className="h-3 w-24" /></div>
              </div>
            ))}
            {!searching && !query && !hasFilters && (
              <div className="text-center py-16 text-muted-foreground">
                <Users className="w-12 h-12 mx-auto mb-3 opacity-30" />
                <p className="text-lg font-medium">{t('search.searchForCreators')}</p>
                <p className="text-sm mt-1">{t('search.useSearchOrFilters')}</p>
              </div>
            )}
            {peopleError && searchResults.length === 0 && !searching && (
              <div className="py-14 text-center" role="alert">
                <p className="font-medium">{t("ui.peopleSearchCouldNotBeLoaded", "People search could not be loaded.")}</p>
                <Button variant="outline" size="sm" className="mt-4 rounded-lg" onClick={() => setRetryCount(c => c + 1)}>{t("common.retry", "Retry")}</Button>
              </div>
            )}
            {!searching && !peopleError && (query || hasFilters) && searchResults.length === 0 && (
              <div className="text-center py-16 text-muted-foreground">
                <Users className="w-12 h-12 mx-auto mb-3 opacity-30" />
                <p className="text-lg font-medium">{t('search.noPeopleFound')}</p>
                <p className="text-sm mt-1">{t('search.tryAdjustFilters')}</p>
              </div>
            )}
            {searchResults.map(u => (
              <Link key={u.id} href={`/profile/${u.username}`}>
                <div className="flex items-center gap-4 p-4 bg-card border border-border/60 rounded-2xl hover:border-primary/30 hover:shadow-md transition-all cursor-pointer">
                  <Avatar className="w-12 h-12 border border-border/50">
                    <AvatarImage src={u.avatarUrl || ''} />
                    <AvatarFallback className="bg-primary/10 text-primary font-semibold">{(u.displayName || u.username || '?').substring(0, 2).toUpperCase()}</AvatarFallback>
                  </Avatar>
                  <div className="flex-1 min-w-0">
                    <p className="flex items-center gap-1.5 font-semibold text-foreground">
                      <span className="truncate">{u.displayName || u.username}</span>
                      <AiBadge isAi={resolveIsAi(u)} />
                    </p>
                    <p className="text-sm text-muted-foreground">@{u.username}</p>
                    {(u as any).headline && <p className="text-xs text-primary/80 truncate mt-0.5">{(u as any).headline}</p>}
                    {u.country && <p className="text-xs text-muted-foreground mt-0.5">📍 {u.country}</p>}
                  </div>
                  <div className="text-end shrink-0">
                    <p className="text-sm font-medium">{u.followersCount ?? 0}</p>
                    <p className="text-xs text-muted-foreground">{t('search.followers')}</p>
                  </div>
                </div>
              </Link>
            ))}
            {peopleHasMore && searchResults.length > 0 && (
              <div className="text-center">
                <Button variant="outline" size="sm" className="rounded-lg" disabled={searching}
                  onClick={() => setPeoplePage(p => p + 1)}>
                  {searching ? t("settings.loading", "Loading…") : t("ui.loadMorePeople", "Load more people")}
                </Button>
              </div>
            )}
          </TabsContent>

          <TabsContent value="groups" className="space-y-3">
            {shouldShowQueryError({ isError: groupsError, isFetching: groupsFetching, isLoading: groupsLoading, hasData: groupRows.length > 0 }) && (
              <div className="py-14 text-center" role="alert">
                <p className="font-medium">{t("ui.groupsCouldNotBeLoaded", "Groups could not be loaded.")}</p>
                <Button variant="outline" size="sm" className="mt-4 rounded-lg" onClick={() => void refetchGroups()}>{t("common.retry", "Retry")}</Button>
              </div>
            )}
            {shouldShowQueryLoading({ isLoading: groupsLoading, isFetching: groupsFetching, hasData: groupRows.length > 0 }) && Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="p-4 bg-card rounded-2xl border border-border/50 space-y-3">
                <div className="flex items-center gap-3"><Skeleton className="w-10 h-10 rounded-full" /><div className="space-y-2"><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-28" /></div></div>
              </div>
            ))}
            {!shouldShowQueryLoading({ isLoading: groupsLoading, isFetching: groupsFetching, hasData: groupRows.length > 0 }) && !groupsError && groupRows.length === 0 && (
              <div className="text-center py-16 text-muted-foreground">
                <Hash className="w-12 h-12 mx-auto mb-3 opacity-30" />
                <p className="text-lg font-medium">{t('search.noGroupsFound')}</p>
              </div>
            )}
            {groupRows.map(g => (
              <Link key={g.id} href={`/groups/${g.id}`}>
                <div className="flex items-center gap-4 p-4 bg-card border border-border/60 rounded-2xl hover:border-primary/30 hover:shadow-md transition-all cursor-pointer">
                  <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center text-xl font-bold shrink-0">
                    {(g.name || '?')[0]}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-foreground truncate">{g.name}</p>
                    <p className="text-xs text-muted-foreground truncate mt-0.5">{g.description}</p>
                    <div className="flex items-center gap-2 mt-1">
                      <Badge variant="outline" className="text-[10px] px-2 py-0">{g.category}</Badge>
                      <span className="text-xs text-muted-foreground">{g.membersCount} {t('search.members')}</span>
                    </div>
                  </div>
                </div>
              </Link>
            ))}
            {groupsHasMore && groupRows.length > 0 && (
              <div className="text-center">
                <Button variant="outline" size="sm" className="rounded-lg" disabled={groupsLoading}
                  onClick={() => setGroupsPage(p => p + 1)}>
                  {groupsLoading ? t("settings.loading", "Loading…") : t("ui.loadMoreGroups", "Load more groups")}
                </Button>
              </div>
            )}
          </TabsContent>

          <TabsContent value="topics" className="space-y-3">
            {trimmed.length < 2 && (
              <p className="py-14 text-center text-sm text-muted-foreground">
                {queryTooShort ? t("ui.typeAtLeast2CharactersTo_84423d", "Type at least 2 characters to search topics.") : t("ui.searchForATopicToSee", "Search for a topic to see matching communities of interest.")}
              </p>
            )}
            {topicsError && topics.length === 0 && !topicsLoading && (
              <div className="py-14 text-center" role="alert">
                <p className="font-medium">{t("ui.topicsCouldNotBeLoaded", "Topics could not be loaded.")}</p>
                <Button variant="outline" size="sm" className="mt-4 rounded-lg" onClick={() => setRetryCount(c => c + 1)}>{t("common.retry", "Retry")}</Button>
              </div>
            )}
            {topicsLoading && topics.length === 0 && Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="p-4 bg-card rounded-2xl border border-border/50"><Skeleton className="h-5 w-40" /></div>
            ))}
            {!topicsLoading && !topicsError && trimmed.length >= 2 && topics.length === 0 && (
              <p className="py-14 text-center text-sm text-muted-foreground">{t("ui.noTopicsMatch", "No topics match “")}{trimmed}”.</p>
            )}
            {topics.map(topic => (
              <Link key={topic.id} href={`/topics/${topic.slug}`}>
                <div className="flex items-center gap-4 p-4 bg-card border border-border/60 rounded-2xl hover:border-primary/30 hover:shadow-md transition-all cursor-pointer">
                  <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <Hash className="w-5 h-5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-foreground truncate">{topic.name || topic.slug}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">{topic.postCount ?? 0} {t("home.posts", "posts")}</p>
                  </div>
                </div>
              </Link>
            ))}
            {topicsHasMore && topics.length > 0 && (
              <div className="text-center">
                <Button variant="outline" size="sm" className="rounded-lg" disabled={topicsLoading}
                  onClick={() => setTopicsOffset(o => o + PAGE)}>
                  {topicsLoading ? t("settings.loading", "Loading…") : t("ui.loadMoreTopics", "Load more topics")}
                </Button>
              </div>
            )}
          </TabsContent>

          {(['library', 'series', 'chains'] as const).map(extraTab => (
            <TabsContent key={extraTab} value={extraTab} className="space-y-3">
              {trimmed.length < 2 && (
                <p className="py-14 text-center text-sm text-muted-foreground">
                  {queryTooShort
                    ? t("ui.typeAtLeast2CharactersTo_baf8d8", "Type at least 2 characters to search {{v1}}.", { v1: extraTab })
                    : t("ui.searchForATermToFind", "Search for a term to find matching {{v1}}.", { v1: extraTab })}
                </p>
              )}
              {extraError && extraRows[extraTab].length === 0 && !extraLoading && (
                <div className="py-14 text-center" role="alert">
                  <p className="font-medium">{extraTab[0].toUpperCase() + extraTab.slice(1)} {t("ui.searchCouldNotBeLoaded_983ae6", "search could not be loaded.")}</p>
                  <Button variant="outline" size="sm" className="mt-4 rounded-lg" onClick={() => setRetryCount(c => c + 1)}>{t("common.retry", "Retry")}</Button>
                </div>
              )}
              {extraLoading && extraRows[extraTab].length === 0 && Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="p-4 bg-card rounded-2xl border border-border/50"><Skeleton className="h-5 w-40" /></div>
              ))}
              {!extraLoading && !extraError && trimmed.length >= 2 && extraRows[extraTab].length === 0 && (
                <p className="py-14 text-center text-sm text-muted-foreground">{t("ui.no", "No")} {extraTab} {t("ui.match_d53527", "match “")}{trimmed}”.</p>
              )}
              {extraRows[extraTab].map(row => {
                const href = extraTab === 'library'
                  ? `/library/${row.slug}`
                  : extraTab === 'series' ? `/series/${row.id}` : `/chains/${row.id}`;
                const author = row.authorDisplayName || row.authorUsername
                  || row.author?.displayName || row.author?.username
                  || row.creatorName || row.creatorUsername;
                const meta = extraTab === 'library'
                  ? [row.category, row.contentType].filter(Boolean).join(' · ')
                  : extraTab === 'series'
                    ? `${row.postCount ?? 0} parts · ${row.followerCount ?? 0} followers`
                    : `${row.entryCount ?? 0} links${row.isComplete ? ' · Complete' : ''}`;
                return (
                  <Link key={row.id} href={href}>
                    <div className="flex items-center gap-4 p-4 bg-card border border-border/60 rounded-2xl hover:border-primary/30 hover:shadow-md transition-all cursor-pointer">
                      {row.thumbnailUrl || row.coverImage ? (
                        <img src={row.thumbnailUrl || row.coverImage} alt="" className="w-12 h-12 rounded-xl object-cover shrink-0" />
                      ) : (
                        <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                          {extraTab === 'library' ? <Library className="w-5 h-5" />
                            : extraTab === 'series' ? <BookOpen className="w-5 h-5" />
                            : <Link2 className="w-5 h-5" />}
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="flex items-center gap-1.5 font-semibold text-foreground">
                          <span className="truncate">{row.title}</span>
                          <AiBadge isAi={resolveIsAi(row, row.author)} />
                        </p>
                        {(row.summary || row.description || row.prompt) && (
                          <p className="text-xs text-muted-foreground truncate mt-0.5">{row.summary || row.description || row.prompt}</p>
                        )}
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {author ? t("ui.by_00a71c", "by {{v1}} ·", { v1: author }) : ''}{meta}
                        </p>
                      </div>
                    </div>
                  </Link>
                );
              })}
              {extraHasMore && extraRows[extraTab].length > 0 && (
                <div className="text-center">
                  <Button variant="outline" size="sm" className="rounded-lg" disabled={extraLoading}
                    onClick={() => setExtraOffset(o => o + PAGE)}>
                    {extraLoading ? t("settings.loading", "Loading…") : t("ui.loadMore", "Load more {{v1}}", { v1: extraTab })}
                  </Button>
                </div>
              )}
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </AppLayout>
  );
}
