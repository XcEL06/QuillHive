import { useState, useEffect } from 'react';
import { BackButton } from "@/components/ui/BackButton";
import { useGetPosts, GetPostsType } from '@workspace/api-client-react';
import { useQuery } from '@tanstack/react-query';
import { AppLayout } from '@/components/layout/AppLayout';
import { PostCard } from '@/components/post/PostCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Search, Users, Flame, Star, UserPlus, Hash, BookOpen, Check, TrendingUp } from 'lucide-react';
import { Link } from 'wouter';
import { getStoredToken, apiFetch } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { useT } from '@/lib/i18n';
import { AiBadge, resolveIsAi } from '@/components/trust/AiBadge';
import { appendPage } from '@/lib/composerValidation';
import { shouldShowQueryError, shouldShowQueryLoading } from '@/lib/queryState';

const EXPLORE_PAGE = 24;
const TOPICS_PAGE = 24;

function SignInPrompt({ action }: { action: string }) {
  const t = useT();
  return (
    <div className="mb-6 flex flex-wrap items-center justify-center gap-3 rounded-2xl border border-border/60 bg-card px-4 py-3 text-sm">
      <span className="text-muted-foreground">{t("ui.signInTo", "Sign in to")} {action}.</span>
      <Button asChild size="sm" className="rounded-lg"><Link href="/login">{t("auth.signIn", "Sign in")}</Link></Button>
    </div>
  );
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const t = useT();
  return (
    <div className="py-14 text-center" role="alert">
      <p className="font-medium text-foreground">{message}</p>
      <p className="mt-1 text-sm text-muted-foreground">{t("ui.thisIsALoadingProblemNot_bdf2b0", "This is a loading problem, not an empty result.")}</p>
      <Button variant="outline" size="sm" className="mt-4 rounded-lg" onClick={onRetry}>{t("common.retry", "Retry")}</Button>
    </div>
  );
}

interface ExploreTopicItem {
  id: number;
  name: string;
  slug: string;
  description?: string | null;
  postCount?: number;
  followerCount?: number;
  emoji?: string | null;
}

interface ExploreCreatorItem {
  id: number;
  username: string;
  displayName?: string;
  avatarUrl?: string | null;
  headline?: string | null;
  followersCount?: number;
  postsCount?: number;
  isAi?: boolean;
}

function TopicsGrid() {
  const [topics, setTopics] = useState<ExploreTopicItem[]>([]);
  const [trending, setTrending] = useState<ExploreTopicItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [followedIds, setFollowedIds] = useState<Set<number>>(new Set());
  const [loadError, setLoadError] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pendingIds, setPendingIds] = useState<Set<number>>(new Set());
  const [retryCount, setRetryCount] = useState(0);
  const t = useT();
  const token = getStoredToken();
  const { toast } = useToast();
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(false);
    const json = async (url: string) => {
      const res = await apiFetch(url, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
    Promise.all([
      json(`/api/topics?limit=${TOPICS_PAGE}&offset=0`),
      token ? json('/api/topics/following').catch(() => []) : Promise.resolve([]),
      json('/api/topics/trending').catch(() => []),
    ]).then(([all, following, trend]) => {
      if (cancelled) return;
      const rows = Array.isArray(all) ? all : [];
      setTopics(rows);
      setHasMore(rows.length === TOPICS_PAGE);
      const ids = new Set<number>((Array.isArray(following) ? following : []).map((t: ExploreTopicItem) => t.id));
      setFollowedIds(ids);
      setTrending(Array.isArray(trend) ? trend : []);
    }).catch(() => { if (!cancelled) setLoadError(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryCount]);

  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const res = await apiFetch(`/api/topics?limit=${TOPICS_PAGE}&offset=${topics.length}`, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = await res.json();
      const page = Array.isArray(rows) ? rows : [];
      const merged = appendPage(topics, page);
      setTopics(merged.rows);
      setHasMore(page.length === TOPICS_PAGE && merged.added > 0);
    } catch {
      toast({ title: t("ui.couldNotLoadMoreTopics", "Could not load more topics"), variant: 'destructive' });
    } finally { setLoadingMore(false); }
  };

  const handleToggle = async (topic: ExploreTopicItem) => {
    if (!token) {
      toast({ title: t("ui.signInToFollowTopics", "Sign in to follow topics"), variant: 'destructive' });
      return;
    }
    if (pendingIds.has(topic.id)) return;
    const isFollowing = followedIds.has(topic.id);
    const apply = (following: boolean) => setFollowedIds(s => {
      const next = new Set(s);
      if (following) next.add(topic.id); else next.delete(topic.id);
      return next;
    });
    apply(!isFollowing); // optimistic, rolled back below on any failure
    setPendingIds(s => new Set(s).add(topic.id));
    try {
      const res = await apiFetch(`/api/topics/${topic.id}/follow`, {
        method: isFollowing ? 'DELETE' : 'POST',
        headers,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      toast({ title: isFollowing ? t('explore.unfollowedTopic', 'Unfollowed') : t('explore.followingTopic', 'Following topic!') });
    } catch {
      apply(isFollowing);
      toast({ title: t('common.failed', 'Failed'), description: t("ui.yourFollowWasNotChanged", "Your follow was not changed."), variant: 'destructive' });
    } finally {
      setPendingIds(s => { const next = new Set(s); next.delete(topic.id); return next; });
    }
  };

  if (loading) {
    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
        {[...Array(12)].map((_, i) => <Skeleton key={i} className="h-28 rounded-2xl" />)}
      </div>
    );
  }
  if (loadError) return <LoadError message="Topics could not be loaded." onRetry={() => setRetryCount(c => c + 1)} />;
  if (topics.length === 0 && trending.length === 0) {
    return <p className="py-14 text-center text-sm text-muted-foreground">{t("ui.noTopicsYetCheckBackAs", "No topics yet. Check back as the hive grows.")}</p>;
  }

  return (
    <div className="space-y-8">
      {trending.length > 0 && (
        <div>
          <div className="flex items-center gap-2 mb-4">
            <TrendingUp className="w-4 h-4 text-primary" />
            <h3 className="font-semibold text-foreground">{t('explore.trendingTopics')}</h3>
          </div>
          <div className="flex flex-wrap gap-2">
            {trending.slice(0, 10).map((topic, i) => (
              <Link key={topic.id ?? i} href={`/topics/${topic.slug}`}>
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-primary/10 text-primary text-sm font-medium hover:bg-primary/20 transition-colors border border-primary/20 cursor-pointer">
                  <Hash className="w-3 h-3" />
                  {topic.name}
                  <span className="text-xs text-primary/70">· {topic.postCount ?? 0}</span>
                </span>
              </Link>
            ))}
          </div>
        </div>
      )}

      <div>
        <h3 className="font-semibold text-foreground mb-4">{t('explore.allTopics')}</h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
      {topics.map(topic => (
        <div key={topic.id} className="bg-card border border-border/60 rounded-2xl p-4 hover:shadow-md hover:border-primary/20 transition-all flex flex-col gap-3">
          <Link href={`/topics/${topic.slug}`} className="flex-1">
            <div className="flex items-center gap-2 mb-1">
              <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center flex-shrink-0">
                <Hash className="w-4 h-4 text-primary" />
              </div>
              <p className="font-semibold text-sm text-foreground">{topic.name}</p>
            </div>
            {topic.description && (
              <p className="text-xs text-muted-foreground line-clamp-2">{topic.description}</p>
            )}
            <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
              <span className="flex items-center gap-1"><Users className="w-3 h-3" /> {topic.followerCount ?? 0}</span>
              <span className="flex items-center gap-1"><BookOpen className="w-3 h-3" /> {topic.postCount ?? 0}</span>
            </div>
          </Link>
          <Button
            size="sm"
            variant={followedIds.has(topic.id) ? 'secondary' : 'outline'}
            onClick={() => handleToggle(topic)}
            disabled={pendingIds.has(topic.id)}
            className="w-full h-7 text-xs rounded-lg gap-1"
          >
            {followedIds.has(topic.id) ? <><Check className="w-3 h-3" /> {t('explore.following')}</> : t('explore.follow')}
          </Button>
        </div>
      ))}
        </div>
        {hasMore && (
          <div className="mt-5 text-center">
            <Button variant="outline" size="sm" className="rounded-lg" disabled={loadingMore} onClick={() => void loadMore()}>
              {loadingMore ? t("settings.loading", "Loading…") : t("ui.loadMoreTopics", "Load more topics")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function CreatorCard({ creator, onFollow }: { creator: ExploreCreatorItem; onFollow?: (username: string) => void }) {
  const t = useT();
  return (
    <div className="bg-card border border-border/60 rounded-2xl p-4 flex flex-col gap-3 hover:shadow-md hover:border-primary/20 transition-all">
      <Link href={`/profile/${creator.username}`} className="flex items-center gap-3 group">
        <Avatar className="h-12 w-12 border-2 border-border group-hover:border-primary transition-colors">
          <AvatarImage src={creator.avatarUrl || ''} />
          <AvatarFallback className="bg-primary/10 text-primary font-semibold">
            {(creator.displayName || creator.username || '?').substring(0, 2)}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 font-semibold text-sm text-foreground group-hover:text-primary transition-colors truncate">
            <span className="truncate">{creator.displayName || creator.username}</span>
            <AiBadge isAi={resolveIsAi(creator)} />
          </p>
          <p className="text-xs text-muted-foreground truncate">{creator.headline || `@${creator.username}`}</p>
        </div>
      </Link>
      <div className="flex items-center justify-between">
        <div className="flex gap-3 text-xs text-muted-foreground">
          <span><strong className="text-foreground">{creator.followersCount ?? 0}</strong> {t('explore.followers')}</span>
          <span><strong className="text-foreground">{creator.postsCount ?? 0}</strong> {t('explore.posts')}</span>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-3 text-xs rounded-lg"
          onClick={() => onFollow?.(creator.username)}
        >
          <UserPlus className="w-3 h-3 me-1" /> {t('explore.follow')}
        </Button>
      </div>
    </div>
  );
}

function CreatorDiscovery() {
  const [recommended, setRecommended] = useState<ExploreCreatorItem[]>([]);
  const [featured, setFeatured] = useState<ExploreCreatorItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [recLimit, setRecLimit] = useState(8);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pendingFollow, setPendingFollow] = useState<string | null>(null);
  const { toast } = useToast();
  const token = getStoredToken();
  const t = useT();
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(false);
    const json = async (url: string) => {
      const res = await apiFetch(url, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
    Promise.all([
      json('/api/users/recommended?limit=8'),
      json('/api/users/featured').catch(() => []),
    ]).then(([recData, featData]) => {
      if (cancelled) return;
      setRecommended(Array.isArray(recData) ? recData : []);
      setFeatured(Array.isArray(featData) ? featData : []);
    }).catch(() => { if (!cancelled) setLoadError(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryCount]);

  const loadMoreCreators = async () => {
    // Recommended is a ranked sample (no stable offset); widen the
    // capped window and dedupe instead of pretending to page.
    const nextLimit = Math.min(20, recLimit + 8);
    if (loadingMore || nextLimit === recLimit) return;
    setLoadingMore(true);
    try {
      const res = await apiFetch(`/api/users/recommended?limit=${nextLimit}`, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = await res.json();
      if (Array.isArray(rows)) setRecommended(current => appendPage(current, rows).rows);
      setRecLimit(nextLimit);
    } catch {
      toast({ title: t("ui.couldNotLoadMorePeople", "Could not load more people"), variant: 'destructive' });
    } finally { setLoadingMore(false); }
  };

  const handleFollow = async (username: string) => {
    if (!token) {
      toast({ title: t("ui.signInToFollowPeople", "Sign in to follow people"), variant: 'destructive' });
      return;
    }
    if (pendingFollow) return;
    setPendingFollow(username);
    const previousRecommended = recommended;
    const previousFeatured = featured;
    setRecommended(c => c.filter(cr => cr.username !== username));
    setFeatured(c => c.filter(cr => cr.username !== username));
    try {
      const res = await apiFetch(`/api/users/${encodeURIComponent(username)}/follow`, {
        method: 'POST',
        headers,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      toast({ title: t('explore.followingUser', 'Following user!') });
    } catch {
      setRecommended(previousRecommended);
      setFeatured(previousFeatured);
      toast({ title: t('explore.followFailed', 'Failed to follow'), description: t("ui.nothingWasChanged", "Nothing was changed."), variant: 'destructive' });
    } finally { setPendingFollow(null); }
  };

  if (!loading && loadError) {
    return <LoadError message="People could not be loaded." onRetry={() => setRetryCount(c => c + 1)} />;
  }
  // A creator featured above never repeats in People to follow.
  const featuredIds = new Set(featured.map(creator => creator.id));
  const visibleRecommended = recommended.filter(creator => !featuredIds.has(creator.id));
  return (
    <div className="space-y-8">
      {!token && <SignInPrompt action="follow people and topics" />}
      {featured.length > 0 && (
        <div>
          <div className="flex items-center gap-2 mb-4">
            <Star className="w-4 h-4 text-amber-500" />
            <h2 className="font-semibold text-foreground">{t('explore.featuredCreators')}</h2>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {featured.map(creator => (
              <CreatorCard key={creator.id} creator={creator} onFollow={handleFollow} />
            ))}
          </div>
        </div>
      )}

      <div>
        <div className="flex items-center gap-2 mb-4">
          <Users className="w-4 h-4 text-primary" />
          <h2 className="font-semibold text-foreground">{t('explore.peopleToFollow')}</h2>
        </div>
        {loading && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {[1,2,3,4,5,6,7,8].map(i => (
              <div key={i} className="bg-card border border-border/50 rounded-2xl p-4 space-y-3">
                <div className="flex items-center gap-3">
                  <Skeleton className="h-12 w-12 rounded-full" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-3 w-20" />
                  </div>
                </div>
                <Skeleton className="h-8 w-full rounded-lg" />
              </div>
            ))}
          </div>
        )}
        {!loading && !loadError && visibleRecommended.length === 0 && featured.length === 0 && (
          <div className="flex flex-col items-center text-center py-16 px-4"><div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center mb-3"><UserPlus className="w-5 h-5 text-muted-foreground" /></div><p className="text-sm font-medium">{t('explore.allCaughtUp')}</p><p className="text-xs text-muted-foreground mt-1">{t("ui.youAreCaughtUpForNow", "You are caught up for now. Explore topics to find more creators.")}</p><Button asChild size="sm" variant="outline" className="mt-4 rounded-xl"><Link href="/explore"><Hash className="w-4 h-4 me-1.5" />{t("network.exploreTopics", "Explore topics")}</Link></Button></div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {visibleRecommended.map(creator => (
            <CreatorCard key={creator.id} creator={creator} onFollow={handleFollow} />
          ))}
        </div>
        {recommended.length > 0 && recLimit < 20 && (
          <div className="mt-5 text-center">
            <Button variant="outline" size="sm" className="rounded-lg" disabled={loadingMore} onClick={() => void loadMoreCreators()}>
              {loadingMore ? t("settings.loading", "Loading…") : t("ui.showMorePeople", "Show more people")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

interface FeaturedPost {
  id: number;
  title?: string | null;
  slug?: string | null;
  excerpt?: string | null;
  coverUrl?: string | null;
  authorId?: number | null;
  authorName?: string | null;
  authorUsername?: string | null;
  authorAvatar?: string | null;
  createdAt?: string | null;
  isFeatured: boolean;
}

function FeaturedThisWeek() {
  const t = useT();
  const token = getStoredToken();
  const { data: featured } = useQuery<{ posts: FeaturedPost[] }>({
    queryKey: ["featured-posts"],
    queryFn: async () => {
      const res = await apiFetch('/api/featured-posts', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    staleTime: 10 * 60 * 1000,
  });

  if (!featured?.posts?.length) return null;

  return (
    <section className="mb-8">
      <div className="flex items-center gap-2 mb-4">
        <span className="text-amber-500 text-lg">✦</span>
        <h2 className="text-sm font-bold uppercase tracking-widest text-muted-foreground">
          {t("ui.featuredByQuillHive", "Featured by QuillHive")}
        </h2>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {featured.posts.map(post => (
          <PostCard key={post.id} post={post as any} />
        ))}
      </div>
    </section>
  );
}

export default function Explore() {
  // Deep links: /explore?tab=topics|creators|content, ?topic=<slug> (topics
  // tab), ?type=story|poem|novel|artwork|post (content category).
  const initialParams = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  const initialTab = initialParams.get('tab');
  const [activeType, setActiveType] = useState<GetPostsType>(
    (['story', 'poem', 'novel', 'artwork', 'post'].includes(initialParams.get('type') ?? '')
      ? initialParams.get('type')
      : null) as GetPostsType,
  );
  const [activeTab, setActiveTabState] = useState(
    initialParams.get('topic') ? 'topics'
      : ['content', 'topics', 'creators'].includes(initialTab ?? '') ? initialTab as string
      : 'content',
  );
  const setActiveTab = (tab: string) => {
    setActiveTabState(tab);
    const params = new URLSearchParams(window.location.search);
    if (tab === 'content') params.delete('tab'); else params.set('tab', tab);
    window.history.replaceState({}, '', `${window.location.pathname}${params.toString() ? `?${params}` : ''}`);
  };
  const [page, setPage] = useState(1);
  const [extraPosts, setExtraPosts] = useState<any[]>([]);
  const [hasMore, setHasMore] = useState(true);
  const { data, isLoading, isError, isFetching, refetch } = useGetPosts({ type: activeType, feed: 'explore', limit: EXPLORE_PAGE, page });
  const token = getStoredToken();
  const firstPagePosts = page === 1 && Array.isArray(data?.posts) ? data.posts : null;
  const [basePosts, setBasePosts] = useState<any[]>([]);
  useEffect(() => {
    if (firstPagePosts) {
      setBasePosts(firstPagePosts);
      setExtraPosts([]);
      setHasMore(firstPagePosts.length === EXPLORE_PAGE);
    }
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (page > 1 && Array.isArray(data?.posts)) {
      setExtraPosts(current => appendPage(current, data.posts as any[]).rows);
      setHasMore(data.posts.length === EXPLORE_PAGE);
    }
  }, [data, page]);
  const explorePosts = appendPage(basePosts, extraPosts).rows;
  const changeType = (type: GetPostsType) => {
    setActiveType(type);
    setPage(1);
    setBasePosts([]);
    setExtraPosts([]);
    setHasMore(true);
  };
  const t = useT();

  const categories = [
    { id: null, label: t('explore.categoryAll') },
    { id: 'story', label: t('explore.categoryStories') },
    { id: 'poem', label: t('explore.categoryPoetry') },
    { id: 'novel', label: t('explore.categoryNovels') },
    { id: 'artwork', label: t('explore.categoryArtwork') },
    { id: 'post', label: t('explore.categoryDiscussions') },
  ] as const;

  return (
    <AppLayout>
      <div className="max-w-7xl mx-auto">
        <BackButton fallback="/" />
        <div className="mb-8 text-center max-w-2xl mx-auto pt-4">
          <h1 className="mb-2 text-[28px] font-bold leading-tight text-foreground md:text-4xl">{t('explore.discover')}</h1>
          <p className="text-[15px] leading-snug text-muted-foreground sm:text-base">
            {t('explore.discoverSubtitle')}
          </p>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="mb-8">
          <TabsList className="grid w-full max-w-md mx-auto grid-cols-3 bg-muted/50 p-1 rounded-xl mb-8">
            <TabsTrigger value="content" className="rounded-lg data-[state=active]:bg-background data-[state=active]:shadow-sm gap-2">
              <Flame className="w-4 h-4" /> {t('explore.tabContent')}
            </TabsTrigger>
            <TabsTrigger value="topics" className="rounded-lg data-[state=active]:bg-background data-[state=active]:shadow-sm gap-2">
              <Hash className="w-4 h-4" /> {t('explore.tabTopics', 'Topics')}
            </TabsTrigger>
            <TabsTrigger value="creators" className="rounded-lg data-[state=active]:bg-background data-[state=active]:shadow-sm gap-2">
              <Users className="w-4 h-4" /> {t('explore.tabCreators', 'Discover People')}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="content">
            {/* Category Filters */}
            <div className="flex flex-wrap justify-center gap-2 mb-8">
              {categories.map((cat) => (
                <button
                  key={cat.label}
                  onClick={() => changeType(cat.id)}
                  className={`px-5 py-2.5 rounded-full font-medium transition-all ${
                    activeType === cat.id
                      ? 'bg-primary text-primary-foreground shadow-md -translate-y-0.5'
                      : 'bg-card text-foreground hover:bg-muted border border-border/50'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            <div className="columns-1 md:columns-2 lg:columns-3 gap-6 space-y-6">
              {isLoading && (
                Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="break-inside-avoid bg-card border border-border/50 rounded-2xl p-5 space-y-4 mb-6">
                    <Skeleton className="h-40 w-full rounded-xl" />
                    <Skeleton className="h-6 w-3/4" />
                    <Skeleton className="h-20 w-full" />
                  </div>
                ))
              )}
              {explorePosts.map((post) => (
                <div key={post.id} className="break-inside-avoid mb-6">
                  <PostCard post={post} />
                </div>
              ))}
            </div>
            {!token && <SignInPrompt action="follow creators, react and save posts" />}
            {shouldShowQueryError({ isError, isFetching, isLoading, hasData: explorePosts.length > 0 }) && (
              <LoadError message="Explore could not be loaded." onRetry={() => void refetch()} />
            )}
            {!isError && !shouldShowQueryLoading({ isLoading, isFetching, hasData: explorePosts.length > 0 }) && explorePosts.length === 0 && (
              <p className="py-14 text-center text-sm text-muted-foreground">
                {t("ui.nothingHereYetInThisCategory", "Nothing here yet in this category. Try another one, or be the first to post.")}
              </p>
            )}
            {explorePosts.length > 0 && hasMore && (
              <div className="pb-8 text-center">
                <Button variant="outline" className="rounded-lg" disabled={isFetching} onClick={() => (isError ? void refetch() : setPage(p => p + 1))}>
                  {isFetching ? t("settings.loading", "Loading…") : t("common.loadMore", "Load more")}
                </Button>
                {shouldShowQueryError({ isError, isFetching }) && <p className="mt-2 text-xs text-destructive">{t("ui.thatPageFailedToLoadYour", "That page failed to load, your place is kept. Try again.")}</p>}
              </div>
            )}
          </TabsContent>

          <TabsContent value="topics">
            <FeaturedThisWeek />
            <TopicsGrid />
          </TabsContent>

          <TabsContent value="creators">
            <CreatorDiscovery />
          </TabsContent>
        </Tabs>
      </div>
    </AppLayout>
  );
}
