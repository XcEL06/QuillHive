import { useEffect, useState } from 'react';
import { BackButton } from "@/components/ui/BackButton";
import { useI18n, useT } from '@/lib/i18n';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { AppLayout } from '@/components/layout/AppLayout';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { ChainCard, type ChainSummary } from '@/components/chains/ChainCard';
import { ChainInvitesPanel } from '@/components/chains/ChainModeration';
import { apiRequest } from '@/lib/api';
import { Link2, Plus, Sparkles, BookOpen, Feather, Mic2, Laugh, Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { shouldShowQueryError, shouldShowQueryLoading } from '@/lib/queryState';

const CATEGORIES = [
  { get label() { return useI18n.getState().t("motion.all", "All"); }, value: '' },
  { get label() { return useI18n.getState().t("ui.fiction", "Fiction"); }, value: 'fiction', icon: BookOpen },
  { get label() { return useI18n.getState().t("explore.categoryPoetry", "Poetry"); }, value: 'poetry', icon: Feather },
  { get label() { return useI18n.getState().t("ui.essay", "Essay"); }, value: 'essay', icon: Sparkles },
  { get label() { return useI18n.getState().t("ui.art", "Art"); }, value: 'art', icon: Mic2 },
  { get label() { return useI18n.getState().t("ui.humor", "Humor"); }, value: 'humor', icon: Laugh },
];

const PAGE_SIZE = 20;

export default function ChainDiscover() {
  const t = useT();
  const [category, setCategory] = useState('');
  const [tab, setTab] = useState('recent');
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [allChains, setAllChains] = useState<ChainSummary[]>([]);

  // Debounce search; any filter change restarts paging from page one.
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(searchInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);
  useEffect(() => { setOffset(0); setAllChains([]); }, [category, tab, query]);

  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['/api/chains', { category, tab, query, offset }],
    queryFn: async () => {
      const params = new URLSearchParams({ tab, limit: String(PAGE_SIZE), offset: String(offset) });
      if (category) params.set('category', category);
      if (query) params.set('q', query);
      return (await apiRequest('GET', `/api/chains?${params}`)).json() as Promise<{
        chains: ChainSummary[]; hasMore?: boolean; nextOffset?: number | null;
      }>;
    },
  });

  const pageChains = Array.isArray(data?.chains) ? data.chains : [];
  const pageKey = pageChains.map((chain) => chain.id).join(',');
  useEffect(() => {
    if (isLoading) return;
    if (offset === 0) {
      setAllChains(pageChains);
    } else if (pageChains.length) {
      setAllChains((prev) => {
        const seen = new Set(prev.map((chain) => chain.id));
        const fresh = pageChains.filter((chain) => !seen.has(chain.id));
        return fresh.length ? [...prev, ...fresh] : prev;
      });
    }
    // Keyed on the fetched page's ids, not array identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offset, pageKey, isLoading]);

  const chains = allChains;
  const hasMore = Boolean(data?.hasMore);
  const active = chains.filter((c) => !c.isComplete);
  const complete = chains.filter((c) => c.isComplete);
  const displayed = tab === 'active' ? active : tab === 'complete' ? complete : chains;

  return (
    <AppLayout>
      <div className="max-w-2xl mx-auto py-6 space-y-6">
        <BackButton fallback="/" />
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
              <Link2 className="w-6 h-6 text-primary" /> {t('chains.title', 'Chains')}
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              {t('chains.subtitle', 'Collaborative creative threads. Add your link. Build something together.')}
            </p>
          </div>
          <Button asChild className="rounded-xl bg-primary hover:bg-primary/90">
            <Link href="/chains/new">
              <Plus className="w-4 h-4" /> {t('chains.newChain', 'New Chain')}
            </Link>
          </Button>
        </div>

        {/* Filter bar */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-hide">
          {CATEGORIES.map((cat) => (
            <button
              key={cat.value}
              onClick={() => setCategory(cat.value)}
              className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-all ${
                category === cat.value
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-background text-muted-foreground border-border hover:border-primary/40 hover:text-foreground'
              }`}
            >
              {cat.icon && <cat.icon className="w-3 h-3" />}
              {cat.label}
            </button>
          ))}
        </div>

        {/* Search */}
        <div className="relative">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" aria-hidden="true" />
          <Input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={t('chains.searchPlaceholder', 'Search chains by title, prompt or description…')}
            aria-label={t('chains.searchLabel', 'Search chains')}
            className="ps-9 rounded-xl"
          />
        </div>

        {/* Tab selector */}
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="bg-muted/50 rounded-xl">
            <TabsTrigger value="recent" className="rounded-lg text-xs">{t("groups.recent", "Recent")}</TabsTrigger>
            <TabsTrigger value="active" className="rounded-lg text-xs">{t("settings.activeStatus", "Active")}</TabsTrigger>
            <TabsTrigger value="complete" className="rounded-lg text-xs">{t("ui.complete", "Complete")}</TabsTrigger>
          </TabsList>
        </Tabs>

        {/* Private-chain invites addressed to the viewer */}
        <ChainInvitesPanel />

        {/* My Chains shortcut */}
        <div className="flex gap-2">
          <Button asChild variant="outline" size="sm" className="rounded-xl text-xs gap-1.5"><Link href="/chains/mine">
              <Link2 className="w-3 h-3" /> {t("ui.myChains", "My Chains")}
            </Link></Button>
        </div>

        {/* Chain list */}
        {shouldShowQueryLoading({ isLoading, isFetching, hasData: displayed.length > 0 }) ? (
          <div className="space-y-4">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-32 w-full rounded-2xl" />
            ))}
          </div>
        ) : shouldShowQueryError({ isError, isFetching, isLoading, hasData: displayed.length > 0 }) ? (
          <div role="alert" className="text-center py-16 bg-muted/20 rounded-3xl border border-dashed border-border">
            <Link2 className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
            <h3 className="font-semibold text-foreground mb-1">{t("ui.couldNotLoadChains", "Could not load chains")}</h3>
            <p className="text-sm text-muted-foreground mb-5">{t("saved.loadErrorDesc", "Check your connection and try again.")}</p>
            <Button variant="outline" className="min-h-11 rounded-xl" onClick={() => void refetch()}>
              {t('common.retry', 'Retry')}
            </Button>
          </div>
        ) : displayed.length === 0 ? (
          <div className="text-center py-16 bg-muted/20 rounded-3xl border border-dashed border-border">
            <Link2 className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
            <h3 className="font-semibold text-foreground mb-1">{query ? t("ui.noChainsMatchYourSearch", "No chains match your search") : t("ui.noChainsYet", "No chains yet")}</h3>
            <p className="text-sm text-muted-foreground mb-5">
              {query ? t("ui.tryADifferentSearchTermOr", "Try a different search term or category.") : t("ui.beTheFirstToStartA", "Be the first to start a collaborative chain!")}
            </p>
            <Button asChild className="rounded-xl gap-2"><Link href="/chains/new">
                <Plus className="w-4 h-4" /> {t("ui.startAChain", "Start a Chain")}
              </Link></Button>
          </div>
        ) : (
          <div className="space-y-4">
            {displayed.map((chain) => (
              <ChainCard key={chain.id} chain={chain} />
            ))}
            {hasMore && (
              <div className="text-center">
                <Button
                  type="button" variant="outline" size="sm" className="min-h-11 rounded-xl"
                  disabled={isFetching}
                  onClick={() => setOffset((current) => data?.nextOffset ?? current + PAGE_SIZE)}
                >
                  {isFetching ? t("settings.loading", "Loading…") : t("ui.loadMoreChains", "Load more chains")}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </AppLayout>
  );
}
