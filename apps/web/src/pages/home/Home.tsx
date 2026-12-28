import { Fragment, useState, useEffect, useRef, useCallback } from 'react';
import { AppLayout } from '@/components/layout/AppLayout';
import { PublicLayout } from '@/components/layout/PublicLayout';
import { PostCard } from '@/components/post/PostCard';
import { PostCardSkeleton } from '@/components/skeletons';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { motion } from 'framer-motion';
import { PenTool, UserPlus, BookOpen, Check, TrendingUp, Rocket, Sparkles, ArrowUpRight, BriefcaseBusiness, Users, Compass, Flame, Search, ShieldCheck, Feather } from 'lucide-react';
import { Link, useLocation } from 'wouter';
import { useAuthStore } from '@/store/auth';
import { useSocketConnection } from '@/hooks/useSocket';
import { apiFetch, apiUrl, getApiErrorMessage, getStoredToken } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { useT } from '@/lib/i18n';
import { reportCaughtError } from '@/lib/reportCaughtError';
import { StreakChip } from '@/components/profile/StreakWidget';
import { SparksRail } from '@/components/sparks/SparksRail';
import { FeaturedHero } from '@/components/FeaturedHero';
import { InlineSparkComposer } from '@/components/sparks/InlineSparkComposer';
import { StoryViewer } from '@/components/sparks/StoryViewer';
import { AdSlot, isAdSenseConfigured } from '@/components/ads/AdSlot';
import { SponsoredAdCard, type SponsoredAd } from '@/components/ads/SponsoredAdCard';
import { getFeedAdPlacementPostIds, getSponsoredAdPlacements } from '@/components/ads/feedAdPlacements';
import { useFeature } from '@/lib/features';
import { AiBadge, resolveIsAi } from '@/components/trust/AiBadge';
import { mergeUniquePosts, feedHasMore } from '@/lib/feedPagination';
import { filterSuggestedCreators } from '@/lib/suggestedCreators';

interface ChecklistItem {
  id: string;
  label: string;
  done: boolean;
  href?: string;
}

type FeedSource = 'explore' | 'following';
type FeedPost = import('@workspace/api-client-react').Post;

function normalizePostsResponse(value: unknown): FeedPost[] | null {
  if (Array.isArray(value)) return value as FeedPost[];
  if (value && typeof value === 'object' && 'posts' in value) {
    const posts = (value as { posts?: unknown }).posts;
    return Array.isArray(posts) ? posts as FeedPost[] : null;
  }
  return null;
}

interface SuggestedCreator {
  id?: number;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  bio?: string;
  headline?: string | null;
  isAi?: boolean;
  isFollowing?: boolean;
  trustBadge?: { isAi?: boolean } | null;
}

interface NewVoicePost {
  id: number;
  title?: string | null;
  excerpt?: string | null;
  content?: string | null;
  author?: {
    username?: string;
    displayName?: string;
    avatarUrl?: string | null;
    isAi?: boolean;
  };
  authorIsAi?: boolean;
}

interface TopicItem {
  id: number;
  name: string;
  slug: string;
  postCount?: number;
  description?: string | null;
  emoji?: string | null;
}

function GettingStartedChecklist() {
  const { user } = useAuthStore();
  const t = useT();
  const STORAGE_KEY = `gh_checklist_dismissed_${user?.id}`;
  const [dismissed, setDismissed] = useState(() => typeof window !== 'undefined' && localStorage.getItem(STORAGE_KEY) === '1');

  const items: ChecklistItem[] = [
    { id: 'avatar', label: t('home.checklist.avatar'), done: !!user?.avatarUrl, href: '/settings' },
    { id: 'bio', label: t('home.checklist.bio'), done: !!user?.bio, href: '/settings' },
    { id: 'post', label: t('home.checklist.post'), done: (user?.postsCount ?? 0) > 0, href: '/write' },
    { id: 'follow', label: t('home.checklist.follow'), done: (user?.followingCount ?? 0) >= 3, href: '/explore' },
    { id: 'share', label: t('home.checklist.share'), done: (user?.postsCount ?? 0) > 0, href: `/profile/${user?.username}` },
  ];

  const doneCount = items.filter(i => i.done).length;
  if (dismissed || doneCount === items.length) return null;

  return (
    <div className="bg-gradient-to-br from-primary/10 to-primary/5 border border-primary/20 rounded-xl p-4 mb-3">
      <div className="flex items-center justify-between mb-3">
        <h2 className="font-semibold text-sm flex items-center gap-2">
          <BookOpen className="w-4 h-4 text-primary" />
          {t('home.checklist.title')} ({doneCount}/{items.length})
        </h2>
        <button onClick={() => { localStorage.setItem(STORAGE_KEY, '1'); setDismissed(true); }} className="text-xs text-muted-foreground hover:text-foreground">{t('home.checklist.dismiss')}</button>
      </div>
      <div className="w-full bg-border rounded-full h-1.5 mb-3">
        <div className="bg-primary rounded-full h-1.5 transition-all" style={{ width: `${(doneCount / items.length) * 100}%` }} />
      </div>
      <ul className="space-y-2">
        {items.map(item => (
          <li key={item.id}>
            <Link href={item.href ?? '#'} className={`flex items-center gap-2.5 text-sm ${item.done ? 'line-through text-muted-foreground' : 'text-foreground hover:text-primary'}`}>
              <span className={`flex-shrink-0 w-4 h-4 rounded-full border flex items-center justify-center ${item.done ? 'bg-primary border-primary' : 'border-border'}`}>
                {item.done && <Check className="w-2.5 h-2.5 text-white" />}
              </span>
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SuggestedCreators() {
  const [creators, setCreators] = useState<SuggestedCreator[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const { user } = useAuthStore();
  const { toast } = useToast();
  const t = useT();

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const token = getStoredToken();
      const res = await apiFetch('/api/users/recommended?limit=5', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setCreators(filterSuggestedCreators(Array.isArray(data) ? data : [], user));
    } catch {
      setCreators([]);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [user?.id, user?.username]);

  useEffect(() => { void load(); }, [load]);

  const handleFollow = async (username: string) => {
    try {
      const token = getStoredToken();
      const res = await apiFetch(`/api/users/${encodeURIComponent(username)}/follow`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setCreators(c => c.filter(creator => creator.username !== username));
      toast({ title: t('home.followingUser', 'Following user!') });
    } catch {
      toast({ title: t('home.followFailed', 'Failed to follow'), variant: 'destructive' });
    }
  };

  if (!loading && loadError) {
    return (
      <div className="flex flex-col items-center text-center py-8 px-4 mb-4 rounded-xl border border-dashed border-border bg-card" role="alert">
        <p className="text-sm font-medium">{t('home.suggestedLoadError', "Couldn't load suggestions")}</p>
        <p className="text-xs text-muted-foreground mt-1">{t('home.suggestedLoadErrorDesc', 'Check your connection and try again.')}</p>
        <Button size="sm" variant="outline" className="mt-4 rounded-lg" onClick={() => void load()}>{t('common.retry', 'Retry')}</Button>
      </div>
    );
  }

  if (!loading && creators.length === 0) {
    return (
      <div className="flex flex-col items-center text-center py-10 px-4 mb-4 rounded-xl border border-dashed border-border bg-card">
        <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center mb-3"><UserPlus className="w-5 h-5 text-muted-foreground" /></div>
        <p className="text-sm font-medium">{t('home.networkWaiting', 'Your network is waiting')}</p>
        <p className="text-xs text-muted-foreground mt-1">{t('home.networkWaitingDesc', 'Explore creators and find voices worth following.')}</p>
        <Button asChild size="sm" className="mt-4 rounded-lg"><Link href="/explore"><UserPlus className="w-4 h-4 me-1.5" /> {t('home.exploreCreators', 'Explore creators')}</Link></Button>
      </div>
    );
  }

  return (
    <div className="bg-card border border-border/60 rounded-xl p-4 mb-4">
      <div className="flex items-center justify-between mb-3">
        <h2 className="font-semibold text-sm text-foreground flex items-center gap-2">
          <UserPlus className="w-4 h-4 text-primary" />
          {t('home.suggestedForYou')}
        </h2>
        <Link href="/explore" className="text-xs text-primary hover:underline">{t('home.seeAll')}</Link>
      </div>
      <div className="space-y-3">
        {loading && [1,2,3].map(i => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="h-9 w-9 rounded-full" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-28" />
              <Skeleton className="h-3 w-20" />
            </div>
          </div>
        ))}
        {creators.map((creator) => (
          <div key={creator.id ?? creator.username} className="flex items-center gap-3">
            <Link href={`/profile/${creator.username}`}>
              <Avatar className="h-9 w-9 border border-border">
                <AvatarImage src={creator.avatarUrl || ''} />
                <AvatarFallback className="bg-primary/10 text-primary text-xs">
                  {creator.displayName?.substring(0, 2)}
                </AvatarFallback>
              </Avatar>
            </Link>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <Link href={`/profile/${creator.username}`} className="min-w-0">
                  <p className="font-medium text-xs text-foreground hover:text-primary truncate">{creator.displayName}</p>
                </Link>
                <AiBadge isAi={resolveIsAi(creator)} />
              </div>
              <p className="text-xs text-muted-foreground truncate">
                {creator.headline || `@${creator.username}`}
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-3 text-xs rounded-lg flex-shrink-0"
              onClick={() => void handleFollow(creator.username)}
            >
              {t('home.follow')}
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}

function NewVoicesSection() {
  const t = useT();
  const [posts, setPosts] = useState<NewVoicePost[]>([]);
  const [loading, setLoading] = useState(true);
  const token = getStoredToken();

  useEffect(() => {
    apiFetch('/api/new-voices?limit=8', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(r => r.ok ? r.json() : [])
      .then(data => setPosts(Array.isArray(data) ? data : []))
      .catch(() => setPosts([]))
      .finally(() => setLoading(false));
  }, []);

  if (!loading && posts.length === 0) {
    return (
      <div className="flex flex-col items-center text-center py-10 px-4 mb-4 rounded-xl border border-dashed border-border">
        <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center mb-3"><Sparkles className="w-5 h-5 text-muted-foreground" /></div>
        <p className="text-sm font-medium">{t('home.freshVoices', 'Fresh voices are on their way')}</p>
        <p className="text-xs text-muted-foreground mt-1">{t('home.freshVoicesDesc', 'Explore the hive to discover more creators.')}</p>
        <Button asChild size="sm" variant="outline" className="mt-4 rounded-lg"><Link href="/explore"><Sparkles className="w-4 h-4 me-1.5" /> {t('home.exploreHive', 'Explore the hive')}</Link></Button>
      </div>
    );
  }

  return (
    <div className="mb-4">
      <div className="flex items-center justify-between mb-2.5">
        <h2 className="font-semibold text-sm text-foreground flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-violet-500" />
          {t('home.freshVoicesTitle', 'Fresh Voices')}
          <Badge className="bg-violet-500/15 text-violet-600 dark:text-violet-400 border-violet-500/20 text-[10px] font-semibold ms-0.5">
            {t('home.newThisMonth', 'New this month')}
          </Badge>
        </h2>
        <p className="text-xs text-muted-foreground">{t('home.discoverNewCreators', 'Discover creators just getting started')}</p>
      </div>

      <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-hide -mx-1 px-1">
        {loading && [1, 2, 3, 4].map(i => (
          <div key={i} className="flex-shrink-0 w-52 bg-card border border-border/60 rounded-xl p-3.5 space-y-2.5">
            <div className="flex items-center gap-2">
              <Skeleton className="w-8 h-8 rounded-full" />
              <div className="space-y-1.5 flex-1">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="h-2.5 w-14" />
              </div>
            </div>
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-3 w-3/4" />
          </div>
        ))}

        {posts.map(post => {
          const author = post.author ?? {};
          const initials = (author.displayName || author.username || '?').slice(0, 2).toUpperCase();
          const excerpt = post.excerpt || (post.content ? post.content.replace(/<[^>]*>/g, '').slice(0, 80) : '');

          return (
            <Link key={post.id} href={`/post/${post.id}`}>
              <div className="flex-shrink-0 w-52 bg-card border border-border/60 rounded-xl p-3.5 space-y-2 hover:border-violet-500/40 transition-all cursor-pointer group">
                <div className="flex items-center gap-2">
                  <Avatar className="w-8 h-8 border border-border flex-shrink-0">
                    <AvatarImage src={author.avatarUrl || ''} />
                    <AvatarFallback className="bg-violet-500/10 text-violet-600 text-xs font-semibold">{initials}</AvatarFallback>
                  </Avatar>
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-foreground group-hover:text-violet-600 transition-colors">
                      <span className="truncate">{author.displayName || author.username}</span>
                      <AiBadge isAi={resolveIsAi(post, author)} />
                    </p>
                    <p className="text-[10px] text-muted-foreground truncate">@{author.username}</p>
                  </div>
                </div>
                <p className="text-sm font-medium text-foreground leading-snug line-clamp-2 group-hover:text-violet-600 transition-colors">
                  {post.title || 'Untitled'}
                </p>
                {excerpt && (
                  <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">{excerpt}</p>
                )}
                <div className="flex items-center gap-2 pt-0.5">
                  <Badge variant="secondary" className="text-[10px] px-1.5 py-0.5 bg-violet-500/8 text-violet-600 dark:text-violet-400 border-violet-500/15">
                    ✨ New creator
                  </Badge>
                </div>
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

function TopicsPanel() {
  const [topics, setTopics] = useState<TopicItem[]>([]);
  const [loading, setLoading] = useState(true);
  const token = getStoredToken();
  const t = useT();

  useEffect(() => {
    apiFetch('/api/topics', { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then(r => (r.ok ? r.json() : []))
      .then(data => setTopics(Array.isArray(data) ? data : []))
      .catch(() => setTopics([]))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return (
    <div className="grid grid-cols-2 gap-3 mb-6">
      {[1,2,3,4].map(i => <Skeleton key={i} className="h-20 rounded-xl" />)}
    </div>
  );

  return (
    <div className="mb-6">
      <div className="flex items-center justify-between mb-3">
        <h2 className="font-semibold text-sm text-foreground flex items-center gap-2">
          <BookOpen className="w-4 h-4 text-primary" />
          {t('home.browseTopics')}
        </h2>
        <Link href="/explore?tab=topics" className="text-xs text-primary hover:underline">{t('home.seeAll')}</Link>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {topics.slice(0, 8).map((topic) => (
          <Link key={topic.id} href={`/topics/${topic.slug}`}>
            <div className="bg-card border border-border/60 rounded-xl p-3 hover:border-primary/40 hover:shadow-md transition-all cursor-pointer group">
              <span className="text-2xl mb-1 block">{topic.emoji || '📝'}</span>
              <p className="font-medium text-sm text-foreground group-hover:text-primary transition-colors truncate">{topic.name}</p>
              {topic.postCount != null && (
                <p className="text-xs text-muted-foreground mt-0.5">{topic.postCount} {t('home.posts')}</p>
              )}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

export default function Home() {
  const t = useT();
  const { user } = useAuthStore();

  if (!user) {
    const features = [
      { icon: ShieldCheck, label: t('home.featureTrust', 'Trust and growth score'), text: t('home.featureTrustDesc', 'See the signals behind your creator profile: consistency, engagement, and the work you are building over time.') },
      { icon: PenTool, label: t('home.featurePublish', 'Publish your thinking'), text: t('home.featurePublishDesc', 'Write posts, share sparks, and shape a public body of work that feels like more than a feed.') },
      { icon: Compass, label: t('home.featureDiscover', 'Be easier to discover'), text: t('home.featureDiscoverDesc', 'Explore topics, follow new voices, and give thoughtful work a better chance to travel.') },
      { icon: BriefcaseBusiness, label: t('home.featureOpportunity', 'Turn proof into opportunity'), text: t('home.featureOpportunityDesc', 'Use your profile, portfolio, workspace, and collaboration tools to make your next brief easier to find.') },
      { icon: Flame, label: t('home.featurePractice', 'Keep your practice visible'), text: t('home.featurePracticeDesc', 'Build a writing streak, collect milestones, and make showing up part of your creative rhythm.') },
    ];

    return (
      <PublicLayout>
        <div className="relative overflow-hidden bg-[radial-gradient(circle_at_85%_8%,hsl(263_70%_41%_/_0.12),transparent_30%),linear-gradient(180deg,hsl(0_0%_100%_/_0.4),transparent_35%)]">
          <section className="max-w-6xl mx-auto px-5 sm:px-8 pt-10 pb-12 lg:pt-16 lg:pb-20">
            <div className="grid lg:grid-cols-[1.04fr_.96fr] gap-10 lg:gap-14 items-center">
              <div className="relative z-10 landing-rise">
                <p className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-primary mb-5">
                  <span className="h-px w-8 bg-primary" /> {t('home.forWorkStillBecoming', 'For work still becoming')}
                </p>
                <h1 className="max-w-3xl text-4xl sm:text-5xl lg:text-6xl leading-[1.02] font-serif font-semibold tracking-[-0.04em] text-foreground">
                  {t('home.heroTitle', 'Your voice deserves a place to grow.')}
                </h1>
                <p className="max-w-xl mt-5 text-base sm:text-lg leading-relaxed text-muted-foreground">
                  {t('home.heroSub', 'Your quill is your voice. Your hive is where it grows. Publish your ideas, make your progress visible, and find the people and opportunities that fit your work.')}
                </p>
                <div className="flex flex-wrap items-center gap-3 mt-7">
                  <Link href="/login?mode=register" className="inline-flex min-h-11 sm:min-h-12 items-center gap-2 px-5 py-2.5 rounded-full bg-primary text-primary-foreground font-semibold shadow-md shadow-primary/20 hover:-translate-y-0.5 transition-transform">
                    {t('home.getStarted', 'Get started')} <ArrowUpRight className="w-4 h-4" />
                  </Link>
                  <Link href="/login" className="inline-flex min-h-11 sm:min-h-12 items-center gap-2 px-5 py-2.5 rounded-full border border-border bg-card/70 font-semibold hover:border-primary/50 transition-colors">
                    {t('nav.login', 'Log in')}
                  </Link>
                  <Link href="/explore" className="inline-flex min-h-11 sm:min-h-12 items-center gap-2 px-3 py-2.5 text-primary font-semibold hover:gap-3 transition-all">
                    {t('nav.explore', 'Explore')} <Compass className="w-4 h-4" />
                  </Link>
                </div>
              </div>

              <div className="relative min-h-[320px] lg:min-h-[420px] landing-rise landing-rise-delay">
                <div className="absolute inset-3 sm:inset-6 rounded-2xl overflow-hidden bg-[#25133d] shadow-lg shadow-primary/20">
                  <img src="/images/auth-bg.png" alt={t('home.inkAlt', 'Ink and paint texture')} className="absolute inset-0 h-full w-full object-cover opacity-80" />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#1a1028] via-[#33184d]/25 to-transparent" />
                  <div className="absolute top-6 start-6 end-6 flex items-center justify-between text-white/80 text-xs uppercase tracking-[0.14em]">
                    <span>{t('home.fieldNotes', 'Field notes / 01')}</span><span>QuillHive</span>
                  </div>
                  <div className="absolute left-6 right-6 bottom-6 text-white">
                    <p className="text-sm text-white/70 mb-3">{t('home.heroCardDesc', 'A home for essays, experiments, questions, and the work after the work.')}</p>
                    <p className="text-2xl sm:text-3xl font-serif leading-tight">{t('home.heroCardTitle', 'Make something worth finding.')}</p>
                  </div>
                </div>
                <div className="absolute -start-1 sm:-start-5 top-12 bg-card border border-border/70 rounded-xl p-3.5 shadow-lg max-w-[200px]">
                  <div className="flex items-center gap-2 text-primary mb-2"><Feather className="w-4 h-4" /><span className="text-xs font-semibold">{t('home.bodyOfWork', 'Your body of work')}</span></div>
                  <p className="text-sm leading-relaxed text-muted-foreground">{t('home.bodyOfWorkDesc', 'A profile that grows as you publish, connect, and keep going.')}</p>
                </div>
                <div className="absolute -end-1 sm:-end-5 bottom-12 bg-[#fff9ee] text-[#2d2117] border border-[#eadbc2] rounded-xl p-3.5 shadow-lg max-w-[205px]">
                  <Search className="w-5 h-5 text-[#e58a32] mb-2" /><p className="text-sm font-medium leading-relaxed">{t('home.beFound', 'Be found for the work you actually want to do.')}</p>
                </div>
              </div>
            </div>
          </section>

          <section id="why" className="border-y border-border/70 bg-card/50">
            <div className="max-w-6xl mx-auto px-5 sm:px-8 py-12 lg:py-16 grid lg:grid-cols-[.8fr_1.2fr] gap-8 lg:gap-16 items-start">
              <div>
                <p className="text-xs uppercase tracking-[0.18em] text-primary mb-3">{t('home.whyEyebrow', 'Why QuillHive exists')}</p>
                <h2 className="text-[28px] sm:text-4xl font-serif font-semibold leading-tight">{t('home.whyTitle', 'The internet is full of noise. Your work needs a trail.')}</h2>
              </div>
              <div className="space-y-5 text-muted-foreground leading-relaxed">
                <p>{t('home.whyPara1', 'Early work is easy to lose: a draft in one place, a project in another, a useful conversation disappearing under a scroll. QuillHive brings those pieces into a public, growing record.')}</p>
                <p>{t('home.whyPara2', 'It is an early platform, still being shaped with the people who use it. There are no inflated numbers here. Just tools for publishing, discovery, trust, practice, and the next opportunity.')}</p>
              </div>
            </div>
          </section>

          <section id="features" className="max-w-6xl mx-auto px-5 sm:px-8 py-12 lg:py-16">
            <div className="max-w-2xl mb-8">
              <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground mb-3">{t('home.surfaceEyebrow', 'The working surface')}</p>
              <h2 className="text-[28px] sm:text-4xl font-serif font-semibold">{t('home.surfaceTitle', 'Small signals. A stronger creative identity.')}</h2>
              <p className="mt-4 text-muted-foreground leading-relaxed">{t('home.surfaceDesc', 'QuillHive gives your practice somewhere to accumulate, so discovery is connected to what you make.')}</p>
            </div>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-8">
              {features.map(({ icon: Icon, label, text }, index) => (
                <article key={label} className={`landing-rise landing-rise-delay-${Math.min(index + 1, 3)}`}>
                  <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center mb-3"><Icon className="w-5 h-5" /></div>
                  <h3 className="text-xl font-serif font-semibold mb-2">{label}</h3>
                  <p className="text-sm leading-relaxed text-muted-foreground">{text}</p>
                </article>
              ))}
            </div>
          </section>

          <section id="how-it-works" className="border-y border-border/70 bg-[#21112f] text-white">
            <div className="max-w-6xl mx-auto px-5 sm:px-8 py-12 lg:py-16">
              <div className="max-w-2xl mb-8">
                <p className="text-xs uppercase tracking-[0.18em] text-violet-200 mb-3">{t('home.howEyebrow', 'How it works')}</p>
                <h2 className="text-[28px] sm:text-4xl font-serif font-semibold">{t('home.howTitle', 'Start with one honest signal.')}</h2>
              </div>
              <div className="grid md:grid-cols-3 gap-8 lg:gap-12">
                {[
                  { number: '01', title: t('home.how1Title', 'Set your point of view'), text: t('home.how1Text', 'Create a profile that says what you care about, what you make, and where you are headed.') },
                  { number: '02', title: t('home.how2Title', 'Publish and connect'), text: t('home.how2Text', 'Share posts and sparks, follow thoughtful voices, and take part in conversations around real interests.') },
                  { number: '03', title: t('home.how3Title', 'Let the record compound'), text: t('home.how3Text', 'Keep publishing, use your workspace, and make it easier for the right people to discover your work.') },
                ].map(({ number, title, text }) => (
                  <div key={number} className="border-t border-white/20 pt-4">
                    <span className="text-sm font-mono text-violet-200">{number}</span>
                    <h3 className="text-xl font-serif font-semibold mt-5 mb-2">{title}</h3>
                    <p className="text-sm leading-relaxed text-white/65">{text}</p>
                  </div>
                ))}
              </div>
            </div>
          </section>

          <section className="max-w-6xl mx-auto px-5 sm:px-8 py-12 lg:py-16">
            <div className="relative overflow-hidden rounded-2xl border border-primary/20 bg-gradient-to-br from-primary/15 via-card to-amber-500/10 px-5 py-10 sm:px-10 sm:py-12 text-center">
              <div className="relative max-w-2xl mx-auto">
                <p className="text-xs uppercase tracking-[0.18em] text-primary mb-4">{t('home.firstMarkEyebrow', 'Make the first mark')}</p>
                <h2 className="text-3xl sm:text-4xl font-serif font-semibold leading-tight">{t('home.firstMarkTitle', 'Your next chapter can start small.')}</h2>
                <p className="mt-5 text-muted-foreground leading-relaxed">{t('home.firstMarkDesc', 'Bring one idea, one project, or one question. Give it a place to grow.')}</p>
                <div className="flex flex-wrap justify-center items-center gap-3 mt-6">
                  <Link href="/login?mode=register" className="inline-flex min-h-11 sm:min-h-12 items-center gap-2 px-5 py-2.5 rounded-full bg-primary text-primary-foreground font-semibold shadow-md shadow-primary/20 hover:-translate-y-0.5 transition-transform">{t('home.getStarted', 'Get started')} <ArrowUpRight className="w-4 h-4" /></Link>
                  <Link href="/explore" className="inline-flex min-h-11 sm:min-h-12 items-center gap-2 px-5 py-2.5 rounded-full border border-border bg-card/70 font-semibold hover:border-primary/50 transition-colors">{t('home.exploreFirst', 'Explore first')}</Link>
                </div>
              </div>
            </div>
          </section>
        </div>
      </PublicLayout>
    );
  }

  return <AuthenticatedHome />;
}

const FEED_PAGE_LIMIT = 20;

function AuthenticatedHome() {
  const t = useT();
  const { token, user } = useAuthStore();
  const initialSource: FeedSource = (() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const tab = params.get('tab');
      if (tab === 'following' || tab === 'explore') return tab;
    } catch { /* ignore */ }
    return 'explore';
  })();
  const [feedSource, setFeedSource] = useState<FeedSource>(initialSource);
  const adsFeatureEnabled = useFeature('ads_enabled');
  const quickPostsEnabled = useFeature('quick_posts_enabled');
  const showFeedAds = feedSource === 'explore' && adsFeatureEnabled && isAdSenseConfigured;
  const [feedPosts, setFeedPosts] = useState<FeedPost[] | null>(null);
  const [feedPage, setFeedPage] = useState(1);
  const [feedHasMorePages, setFeedHasMorePages] = useState(false);
  const [feedLoading, setFeedLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [blockedAuthorIds, setBlockedAuthorIds] = useState<ReadonlySet<number>>(new Set());
  const [storyViewer, setStoryViewer] = useState<{ groups: any[]; startIndex: number } | null>(null);
  const [watchedSparkAuthorIds, setWatchedSparkAuthorIds] = useState<ReadonlySet<number>>(new Set());
  const [deletedSparkIds, setDeletedSparkIds] = useState<ReadonlySet<number>>(new Set());
  const [sparksRailHidden, setSparksRailHidden] = useState(false);
  const [sponsoredAds, setSponsoredAds] = useState<SponsoredAd[]>([]);
  const [latestSeenTimestamp, setLatestSeenTimestamp] = useState<string | null>(null);
  const [newPostsAvailable, setNewPostsAvailable] = useState(0);
  const feedRequestRef = useRef(0);
  const feedPostsRef = useRef<FeedPost[]>([]);

  useSocketConnection();

  /**
   * One paged fetch for both tabs. The API paginates by page/limit
   * offset with no cursor/hasMore on /api/feed (contract note for
   * Part A), and ranked pages can overlap, so appends dedupe by id and
   * stop on a short or all-duplicate page (see lib/feedPagination).
   */
  const fetchFeedPage = useCallback(async (source: FeedSource, page: number, append: boolean) => {
    const requestId = ++feedRequestRef.current;
    if (append) { setLoadingMore(true); setLoadMoreError(null); }
    else { setFeedLoading(true); setFeedError(null); }
    const applyPage = (posts: FeedPost[], hasMoreFlag: boolean | undefined) => {
      if (requestId !== feedRequestRef.current) return;
      const merged = mergeUniquePosts(append ? feedPostsRef.current : [], posts);
      feedPostsRef.current = merged.posts;
      setFeedPosts(merged.posts);
      setFeedHasMorePages(
        typeof hasMoreFlag === 'boolean' ? hasMoreFlag && merged.added > 0 : feedHasMore(posts.length, merged.added, FEED_PAGE_LIMIT),
      );
      setFeedPage(page);
      if (!append) {
        // New-posts pill baseline: newest post on the fresh first page.
        // Load-more pages are older and must not move this baseline.
        const newest = posts.reduce<string | null>(
          (max, post) => (!max || new Date(post.createdAt).getTime() > new Date(max).getTime() ? post.createdAt : max),
          null,
        );
        setLatestSeenTimestamp(newest ?? new Date().toISOString());
        setNewPostsAvailable(0);
      }
    };
    try {
      const url = source === 'following'
        ? `/api/posts?feed=following&limit=${FEED_PAGE_LIMIT}&page=${page}`
        : `/api/feed?type=algorithmic&limit=${FEED_PAGE_LIMIT}&page=${page}`;
      const res = await apiFetch(url);
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load the feed.'));
      const payload = await res.json() as { hasMore?: unknown };
      const posts = normalizePostsResponse(payload);
      if (!posts) throw new Error('The feed returned an invalid response.');
      applyPage(posts, typeof payload?.hasMore === 'boolean' ? payload.hasMore : undefined);
    } catch (error) {
      if (source !== 'explore') {
        if (requestId !== feedRequestRef.current) return;
        const message = error instanceof Error ? error.message : 'Could not load posts.';
        if (append) setLoadMoreError(message);
        else { setFeedPosts([]); setFeedError(message); }
        return;
      }
      // Explore fallback: plain post list, same page so Load More keeps working.
      try {
        const res = await apiFetch(`/api/posts?limit=${FEED_PAGE_LIMIT}&page=${page}`);
        if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load posts.'));
        const payload = await res.json() as { hasMore?: unknown };
        const posts = normalizePostsResponse(payload);
        if (!posts) throw new Error('Posts returned an invalid response.');
        applyPage(posts, typeof payload?.hasMore === 'boolean' ? payload.hasMore : undefined);
      } catch (fallbackError) {
        if (requestId !== feedRequestRef.current) return;
        const primaryMessage = error instanceof Error ? error.message : 'Could not load the feed.';
        const fallbackMessage = fallbackError instanceof Error ? fallbackError.message : 'Could not load posts.';
        if (append) setLoadMoreError(`${primaryMessage} ${fallbackMessage}`);
        else { setFeedPosts([]); setFeedError(`${primaryMessage} ${fallbackMessage}`); }
      }
    } finally {
      if (requestId === feedRequestRef.current) {
        setFeedLoading(false);
        setLoadingMore(false);
      }
    }
  }, []);

  useEffect(() => {
    void fetchFeedPage(feedSource, 1, false);
  }, [feedSource, token, fetchFeedPage]);

  useEffect(() => {
    // Paid Sponsored ads are independent of AdSense configuration; only
    // the ads_enabled flag (and being signed in) gates them.
    if (!user || !adsFeatureEnabled) { setSponsoredAds([]); return; }
    let active = true;
    apiFetch('/api/ads/feed')
      .then(async (res) => (res.ok ? res.json() as Promise<{ ads?: SponsoredAd[] }> : { ads: [] }))
      .then((data) => { if (active) setSponsoredAds(data.ads ?? []); })
      .catch(() => { if (active) setSponsoredAds([]); });
    return () => { active = false; };
  }, [user, adsFeatureEnabled]);

  useEffect(() => {
    const removeDeletedPost = (event: Event) => {
      const { postId } = (event as CustomEvent<{ postId: number }>).detail;
      feedPostsRef.current = feedPostsRef.current.filter(post => post.id !== postId);
      setFeedPosts(feedPostsRef.current);
    };
    const hideBlockedAuthor = (event: Event) => {
      const { authorId } = (event as CustomEvent<{ authorId: number }>).detail ?? {};
      if (authorId == null) return;
      setBlockedAuthorIds(current => new Set(current).add(authorId));
    };
    window.addEventListener('quillhive:post-deleted', removeDeletedPost);
    window.addEventListener('quillhive:author-blocked', hideBlockedAuthor);
    return () => {
      window.removeEventListener('quillhive:post-deleted', removeDeletedPost);
      window.removeEventListener('quillhive:author-blocked', hideBlockedAuthor);
    };
  }, []);

  const displayPosts = (feedPosts ?? []).filter(
    post => post.type !== 'spark' && !blockedAuthorIds.has(post.authorId ?? post.author?.id),
  );
  const adPlacementPostIds = showFeedAds
    ? getFeedAdPlacementPostIds(displayPosts)
    : new Set<number>();
  // Sponsored cards only ever sit between/after real posts — never above
  // an empty Following (or empty Explore) state.
  const sponsoredPlacements = displayPosts.length > 0
    ? getSponsoredAdPlacements(displayPosts.length, sponsoredAds.length)
    : { afterPostIndex: new Map<number, number>(), trailingAdIndexes: [] as number[] };
  const trailingSponsoredAds = sponsoredPlacements.trailingAdIndexes.map((adIndex) => (
    <div key={`sponsored-trailing-${sponsoredAds[adIndex].id}`} className="my-4">
      <SponsoredAdCard ad={sponsoredAds[adIndex]} />
    </div>
  ));
  const isDisplayLoading = feedLoading || feedPosts === null;
  const feedLoadFailed = Boolean(feedError);

  useEffect(() => {
    // The count endpoint counts the whole Explore feed; it has no
    // following-only mode yet (contract note for Part A), so the pill
    // would lie on the Following tab. Only poll/show it on Explore.
    if (!latestSeenTimestamp || feedSource !== 'explore') return;
    const pollForNewPosts = async () => {
      // Background tabs do not need a live badge; polling them burned
      // bandwidth forever. The count refreshes on return to the tab.
      if (document.visibilityState !== "visible") return;
      try {
        const res = await apiFetch(`/api/feed?since=${encodeURIComponent(latestSeenTimestamp)}&count=1`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) return;
        const data = await res.json() as { count?: unknown };
        setNewPostsAvailable(typeof data.count === "number" ? Math.max(0, data.count) : 0);
      } catch (error) {
        console.error('[home] new-post polling failed', error);
        reportCaughtError(error, { action: 'poll_new_posts' });
      }
    };
    const interval = window.setInterval(() => void pollForNewPosts(), 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void pollForNewPosts(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [latestSeenTimestamp, token, feedSource]);

  const handleSourceChange = (val: FeedSource) => {
    feedRequestRef.current += 1;
    setFeedSource(val);
    feedPostsRef.current = [];
    setFeedPosts(null);
    setFeedPage(1);
    setFeedHasMorePages(false);
    setFeedError(null);
    setLoadMoreError(null);
    setLatestSeenTimestamp(null);
    setNewPostsAvailable(0);
  };

  const handleRefreshFeed = async () => {
    setNewPostsAvailable(0);
    await fetchFeedPage(feedSource, 1, false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleLoadMore = () => {
    if (loadingMore || feedLoading || !feedHasMorePages) return;
    void fetchFeedPage(feedSource, feedPage + 1, true);
  };

  return (
    <>
    <AppLayout>
      <div className="max-w-6xl mx-auto">
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0 max-w-2xl">
        <div className="flex flex-col gap-3 mb-3 pt-3">
          <div className="flex items-center justify-between">
            <h1 className="text-xl font-bold text-foreground flex items-center gap-3">
              <StreakChip />
            </h1>
            <Tabs value={feedSource} onValueChange={(v) => handleSourceChange(v as FeedSource)}>
              <TabsList className="flex gap-0.5 bg-muted/50 p-1 rounded-lg">
                <TabsTrigger value="explore" className="rounded-lg data-[state=active]:bg-background data-[state=active]:shadow-sm text-xs shrink-0 px-2.5" data-testid="tab-explore">{t('home.tabs.explore')}</TabsTrigger>
                <TabsTrigger value="following" className="rounded-lg data-[state=active]:bg-background data-[state=active]:shadow-sm text-xs shrink-0 px-2.5" data-testid="tab-following">{t('home.tabs.following')}</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

        </div>

        {/* Sticky Sparks rail: stays under the app header for the whole
            scroll; user can hide it to a slim bar (see SparksRail).
            Renders nothing when quick_posts_enabled is off. */}
        <SparksRail
          watchedAuthorIds={watchedSparkAuthorIds}
          deletedSparkIds={deletedSparkIds}
          onHiddenChange={setSparksRailHidden}
          onOpenViewer={(group, orderedGroups) => setStoryViewer({
            groups: orderedGroups,
            startIndex: Math.max(0, orderedGroups.findIndex((g) => g.authorId === group.authorId)),
          })}
        />

        <FeaturedHero />
        <InlineSparkComposer onPosted={() => void handleRefreshFeed()} />

        <div>
          {feedSource === 'explore' && newPostsAvailable > 0 && !isDisplayLoading && (
            <button
              type="button"
              onClick={() => void handleRefreshFeed()}
              className={`sticky z-10 mx-auto my-3 block rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-lg ${!quickPostsEnabled ? 'top-16' : sparksRailHidden ? 'top-[calc(4rem+3.25rem)]' : 'top-[calc(4rem+5.75rem)]'}`}
            >
              {newPostsAvailable === 1
                ? t('home.newPostPillOne', '1 new post — tap to view')
                : t('home.newPostPillMany', '{{count}} new posts — tap to view', { count: newPostsAvailable })}
            </button>
          )}

          {isDisplayLoading && (
            Array.from({ length: 3 }).map((_, i) => <PostCardSkeleton key={i} />)
          )}

          {feedLoadFailed && !isDisplayLoading && (
            <div className="my-4 text-center py-10 text-destructive bg-destructive/10 rounded-xl border border-destructive/20">
              <p>{feedError || t('home.failedToLoad', 'Failed to load feed. Please try again.')}</p>
              <Button type="button" variant="outline" className="mt-4" onClick={() => void handleRefreshFeed()}>
                {t('common.retry', 'Retry')}
              </Button>
            </div>
          )}

          {displayPosts.length === 0 && !isDisplayLoading && !feedLoadFailed && (
            <div className="my-4 text-center py-10 bg-muted/20 rounded-xl border border-dashed border-border">
              <div className="bg-gradient-to-br from-primary/10 to-violet-500/10 w-12 h-12 rounded-full flex items-center justify-center mx-auto mb-3">
                {feedSource === 'following' ? <UserPlus className="w-8 h-8 text-primary" /> : <Rocket className="w-8 h-8 text-primary" />}
              </div>
              <h3 className="text-xl font-semibold mb-2">
                {feedSource === 'following' ? t('home.welcomeTitle', 'Welcome to QuillHive') : t('home.beFirst', 'Be the first to share')}
              </h3>
              <p className="text-muted-foreground max-w-xs mx-auto text-sm mb-5">
                {feedSource === 'following'
                  ? t('home.emptyFollowingDesc', "Your quill is your voice. Your hive is where it grows. Follow people whose voices you value and start building your hive.")
                  : t('home.emptyExploreDesc', 'The first posts here get the most visibility. Start your growth journey now.')}
              </p>
              <Button asChild className="rounded-xl bg-gradient-to-r from-primary to-violet-500 border-0 text-white gap-2"><Link href={feedSource === 'following' ? '/explore' : '/write'}>
                  {feedSource === 'following' ? <><UserPlus className="w-4 h-4" /> {t('home.exploreHive', 'Explore the hive')}</> : <><TrendingUp className="w-4 h-4" /> {t('home.postAndGrow', 'Post & Grow')}</>}
                </Link></Button>
            </div>
          )}

          {displayPosts.map((post, postIndex) => {
            const sponsoredIndex = sponsoredPlacements.afterPostIndex.get(postIndex);
            const sponsoredAd = sponsoredIndex === undefined ? undefined : sponsoredAds[sponsoredIndex];
            return (
              <Fragment key={post.id}>
                <PostCard post={post} feedStyle="row" />
                {sponsoredAd && (
                  <div className="my-4"><SponsoredAdCard ad={sponsoredAd} /></div>
                )}
                {adPlacementPostIds.has(post.id) && (
                  <div className="my-4">
                    <AdSlot key={`home-explore-${post.id}`} placementId={`home-explore-${post.id}`} />
                  </div>
                )}
              </Fragment>
            );
          })}
          {displayPosts.length > 0 && trailingSponsoredAds}

          {displayPosts.length > 0 && !isDisplayLoading && (
            <div className="flex flex-col items-center gap-2 pb-4 pt-2">
              {loadMoreError ? (
                <>
                  <p className="text-sm text-destructive" role="alert">{t('home.loadMoreFailed', "Couldn't load more posts.")}</p>
                  <Button type="button" variant="outline" className="rounded-lg" onClick={handleLoadMore} disabled={loadingMore}>
                    {t('common.retry', 'Retry')}
                  </Button>
                </>
              ) : feedHasMorePages ? (
                <Button type="button" variant="outline" className="rounded-lg" onClick={handleLoadMore} disabled={loadingMore} aria-busy={loadingMore}>
                  {loadingMore ? t('home.loadingMore', 'Loading more…') : t('home.loadMore', 'Load more')}
                </Button>
              ) : feedPage > 1 ? (
                <p className="text-xs text-muted-foreground">{t('home.endOfFeed', "You're all caught up.")}</p>
              ) : null}
            </div>
          )}
        </div>
        </div>

        <aside className="hidden lg:block pt-3">
          <div className="sticky top-24">
            <GettingStartedChecklist />
            <SuggestedCreators />
            <div className="rounded-xl border border-border/60 bg-gradient-to-br from-primary/10 via-card to-violet-500/5 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-primary">{t('home.whyQuillhive', 'Why QuillHive')}</p>
              <h2 className="mt-2 text-xl font-bold">{t('home.growWithYourVoice', 'Grow with your voice.')}</h2>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t('home.growWithYourVoiceDesc', 'Share meaningful work, meet collaborators, and turn consistent practice into real opportunities.')}</p>
              <Link href="/explore" className="mt-4 inline-flex text-sm font-semibold text-primary hover:underline">{t('home.discoverCreators', 'Discover creators')} →</Link>
            </div>
          </div>
        </aside>
      </div>
      </div>
    </AppLayout>
    {storyViewer && (
      <StoryViewer
        groups={storyViewer.groups}
        startIndex={storyViewer.startIndex}
        onClose={() => setStoryViewer(null)}
        onSparkDeleted={(sparkId) => setDeletedSparkIds((current) => new Set(current).add(sparkId))}
        onGroupFullyWatched={(authorId) => setWatchedSparkAuthorIds((current) => {
          if (current.has(authorId)) return current;
          const next = new Set(current);
          next.add(authorId);
          return next;
        })}
      />
    )}
    </>
  );
}
