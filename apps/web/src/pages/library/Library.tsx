import { useState, useEffect } from "react";
import { BackButton } from "@/components/ui/BackButton";
import { Link, useLocation } from "wouter";
import { AppLayout } from "@/components/layout/AppLayout";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Search, BookOpen, Eye, Bookmark, Star, FileText,
  Headphones, Video, FolderOpen, Link as LinkIcon, ChevronDown,
} from "lucide-react";
import { useI18n, useT } from "@/lib/i18n";
import { getInitials } from "@/lib/utils";
import { getStoredToken, apiFetch } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { AiBadge, resolveIsAi } from "@/components/trust/AiBadge";
import {
  LibraryAdminQueue, LibraryAdminReports, MyLibraryEntries, MyLibrarySaves,
  isLibraryAdmin, useLibraryQueueCount,
} from "./LibraryPanels";

interface LibraryEntryCard {
  id: number;
  slug: string;
  title: string;
  summary: string;
  category: string;
  contentType: string;
  thumbnailUrl: string | null;
  tags: string[];
  license: string;
  viewCount: number;
  saveCount: number;
  isFeatured: boolean;
  publishedAt: string;
  authorId: number;
  authorUsername: string;
  authorDisplayName: string;
  authorAvatarUrl: string | null;
  authorIsAi?: boolean;
}

type LibraryTab = "browse" | "saves" | "mine" | "queue";

const CATEGORIES = [
  { key: "all", get label() { return useI18n.getState().t("ui.all", "📖 All"); } },
  { key: "writing_literature", get label() { return useI18n.getState().t("ui.writingLiterature", "📝 Writing & Literature"); } },
  { key: "science_research", get label() { return useI18n.getState().t("ui.scienceResearch", "🔬 Science & Research"); } },
  { key: "technology_code", get label() { return useI18n.getState().t("ui.technologyCode", "💻 Technology & Code"); } },
  { key: "business_strategy", get label() { return useI18n.getState().t("ui.businessStrategy", "📊 Business & Strategy"); } },
  { key: "art_design", get label() { return useI18n.getState().t("ui.artDesign", "🎨 Art & Design"); } },
  { key: "music_audio", get label() { return useI18n.getState().t("ui.musicAudio", "🎵 Music & Audio"); } },
  { key: "film_motion", get label() { return useI18n.getState().t("ui.filmMotion", "🎬 Film & Motion"); } },
  { key: "philosophy_ideas", get label() { return useI18n.getState().t("ui.philosophyIdeas", "💡 Philosophy & Ideas"); } },
  { key: "history_culture", get label() { return useI18n.getState().t("ui.historyCulture", "🏛️ History & Culture"); } },
  { key: "education_learning", get label() { return useI18n.getState().t("ui.educationLearning", "📚 Education & Learning"); } },
  { key: "health_wellbeing", get label() { return useI18n.getState().t("ui.healthWellbeing", "🌿 Health & Wellbeing"); } },
  { key: "environment_nature", get label() { return useI18n.getState().t("ui.environmentNature", "🌍 Environment & Nature"); } },
  { key: "law_society", get label() { return useI18n.getState().t("ui.lawSociety", "⚖️ Law & Society"); } },
  { key: "language_communication", get label() { return useI18n.getState().t("ui.languageCommunication", "🗣️ Language & Communication"); } },
  { key: "open_reference", get label() { return useI18n.getState().t("ui.openReference", "📖 Open Reference"); } },
];

const CONTENT_TYPES = [
  { key: "all", get label() { return useI18n.getState().t("motion.all", "All"); } },
  { key: "article", get label() { return useI18n.getState().t("ui.articles", "Articles"); } },
  { key: "audio", get label() { return useI18n.getState().t("library.contentTypes.audio", "Audio"); } },
  { key: "video", get label() { return useI18n.getState().t("library.contentTypes.video", "Video"); } },
  { key: "document", get label() { return useI18n.getState().t("ui.documents", "Documents"); } },
  { key: "collection", get label() { return useI18n.getState().t("collections.title", "Collections"); } },
  { key: "reference", get label() { return useI18n.getState().t("library.contentTypes.reference", "Reference"); } },
];

function ContentTypeIcon({ type }: { type: string }) {
  const cls = "w-3.5 h-3.5";
  switch (type) {
    case "audio": return <Headphones className={cls} />;
    case "video": return <Video className={cls} />;
    case "document": return <FileText className={cls} />;
    case "collection": return <FolderOpen className={cls} />;
    case "reference": return <LinkIcon className={cls} />;
    default: return <BookOpen className={cls} />;
  }
}

function LicenseBadge({ license }: { license: string }) {
  const labels: Record<string, string> = {
    cc_by: "CC BY",
    cc_by_sa: "CC BY-SA",
    cc_by_nc: "CC BY-NC",
    cc0: "CC0",
    all_rights_reserved: "© All Rights Reserved",
  };
  return (
    <span className="text-[10px] font-mono bg-muted text-muted-foreground px-1.5 py-0.5 rounded border border-border">
      {labels[license] ?? license}
    </span>
  );
}

export default function Library() {
  const t = useT();
  const [, setLocation] = useLocation();
  const { user, isAuthenticated } = useAuthStore();
  const isAdmin = isLibraryAdmin(user?.role);
  const [tab, setTab] = useState<LibraryTab>(() => {
    const requested = new URLSearchParams(window.location.search).get("tab");
    return requested === "saves" || requested === "mine" || requested === "queue"
      ? requested
      : "browse";
  });
  const [queueCount, setQueueCount] = useState<number | null>(null);
  const fetchedQueueCount = useLibraryQueueCount(isAdmin);
  const pendingCount = queueCount ?? fetchedQueueCount;

  function selectTab(next: LibraryTab) {
    setTab(next);
    const params = new URLSearchParams(window.location.search);
    if (next === "browse") params.delete("tab");
    else params.set("tab", next);
    setLocation(params.toString() ? `/library?${params.toString()}` : "/library");
  }
  const [entries, setEntries] = useState<LibraryEntryCard[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [category, setCategory] = useState("all");
  const [contentType, setContentType] = useState("all");
  const [q, setQ] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [loadError, setLoadError] = useState("");

  async function fetchEntries(opts: {
    page?: number;
    category?: string;
    contentType?: string;
    q?: string;
    append?: boolean;
  }) {
    const p = opts.page ?? 1;
    const isAppend = opts.append ?? false;
    if (isAppend) setLoadingMore(true);
    else setLoading(true);

    const params = new URLSearchParams({ page: String(p), limit: "20" });
    if (opts.category && opts.category !== "all") params.set("category", opts.category);
    if (opts.contentType && opts.contentType !== "all") params.set("contentType", opts.contentType);
    if (opts.q) params.set("q", opts.q);

    const token = getStoredToken();
    const res = await apiFetch(`/api/library?${params.toString()}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }).catch(() => null);

    if (res?.ok) {
      const data = await res.json();
      setLoadError("");
      setTotal(data.total ?? 0);
      const entries = Array.isArray(data?.entries) ? data.entries : [];
      setEntries(prev => isAppend ? [...prev, ...entries] : entries);
    } else if (!isAppend) {
      setLoadError(
        res
          ? t("ui.couldNotLoadTheLibraryPlease", "Could not load the Library ({{v1}}). Please try again.", { v1: res.status })
          : "Could not load the Library. Check your connection and try again.",
      );
      setEntries([]);
      setTotal(0);
    }
    if (isAppend) setLoadingMore(false);
    else setLoading(false);
  }

  useEffect(() => {
    setPage(1);
    fetchEntries({ page: 1, category, contentType, q });
  }, [category, contentType, q]);

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    setQ(searchInput.trim());
  }

  function loadMore() {
    const next = page + 1;
    setPage(next);
    fetchEntries({ page: next, category, contentType, q, append: true });
  }

  const hasMore = entries.length < total;

  return (
    <AppLayout>
      <div className="max-w-6xl mx-auto py-8">
        <BackButton fallback="/" />
        {/* Header */}
        <div className="text-center mb-10">
          <div className="inline-flex items-center gap-2 bg-primary/10 text-primary rounded-full px-4 py-1.5 text-sm font-medium mb-4">
            <BookOpen className="w-4 h-4" />
            {t("library.title", "QuillHive Library")}
          </div>
          <h1 className="mb-2 text-[28px] font-bold leading-tight sm:text-4xl">
            {t("ui.freeKnowledgeCreatorAttributed", "Free knowledge, creator-attributed,")}<br className="hidden sm:block" /> {t("ui.openToTheWorld", "open to the world.")}
          </h1>
          <p className="text-muted-foreground max-w-xl mx-auto">
            {t("ui.permanentlyIndexedSearchEngineAccessibleEvery", "Permanently indexed. Search-engine accessible. Every entry attributes its creator.")}
          </p>
          <div className="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
            <form onSubmit={handleSearch} className="flex gap-2 flex-1 max-w-md">
              <div className="relative flex-1">
                <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                  className="ps-9"
                  placeholder={t("ui.searchTheLibrary", "Search the library...")}
                  value={searchInput}
                  onChange={e => setSearchInput(e.target.value)}
                />
              </div>
              <Button type="submit">{t("common.search", "Search")}</Button>
            </form>
            <Button asChild variant="outline">
              <Link href="/library/new">{t("ui.addToLibrary", "+ Add to Library")}</Link>
            </Button>
          </div>
        </div>

        {/* Section tabs: browse / my saves / my entries / admin review queue */}
        <div className="hide-scrollbar mb-6 flex flex-nowrap gap-1.5 overflow-x-auto overscroll-x-contain pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label={t("library.sections", "Library sections")}>
          {([
            { key: "browse", label: t("library.tabBrowse", "Browse") },
            ...(isAuthenticated
              ? [
                  { key: "saves", label: t("library.tabSaves", "My Saves") },
                  { key: "mine", label: t("library.tabMine", "My Entries") },
                ]
              : []),
            ...(isAdmin
              ? [{ key: "queue", label: t("library.tabQueue", "Review queue") }]
              : []),
          ] as Array<{ key: LibraryTab; label: string }>).map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              onClick={() => selectTab(item.key)}
              className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border/70 px-3.5 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                tab === item.key
                  ? "bg-primary text-primary-foreground"
                  : "bg-card text-muted-foreground hover:text-foreground"
              }`}
            >
              {item.label}
              {item.key === "queue" && pendingCount !== null && pendingCount > 0 && (
                <span
                  className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white"
                  aria-label={t("library.pendingCount", "{{count}} pending", { count: pendingCount })}
                >
                  {pendingCount}
                </span>
              )}
            </button>
          ))}
        </div>

        {tab === "saves" && (isAuthenticated
          ? <MyLibrarySaves />
          : <p className="py-12 text-center text-sm text-muted-foreground">{t("library.signInSaves", "Sign in to see your saved entries.")}</p>)}
        {tab === "mine" && (isAuthenticated
          ? <MyLibraryEntries />
          : <p className="py-12 text-center text-sm text-muted-foreground">{t("library.signInMine", "Sign in to see your entries.")}</p>)}
        {tab === "queue" && (isAdmin
          ? <><LibraryAdminQueue onCountChange={setQueueCount} /><LibraryAdminReports /></>
          : <p className="py-12 text-center text-sm text-muted-foreground">{t("library.queueAdminOnly", "The review queue is for Library admins.")}</p>)}

        {tab === "browse" && (<>
        {/* Category Tabs */}
        <div className="flex gap-2 overflow-x-auto pb-2 mb-4 hide-scrollbar">
          {CATEGORIES.map(cat => (
            <button
              key={cat.key}
              onClick={() => setCategory(cat.key)}
              className={`shrink-0 px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
                category === cat.key
                  ? "bg-primary text-primary-foreground"
                  : "bg-card text-muted-foreground hover:text-foreground"
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        {/* Content Type Chips */}
        <div className="flex gap-2 flex-wrap mb-6">
          {CONTENT_TYPES.map(ct => (
            <button
              key={ct.key}
              onClick={() => setContentType(ct.key)}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium transition-colors border ${
                contentType === ct.key
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border bg-background text-muted-foreground hover:border-primary/50"
              }`}
            >
              <ContentTypeIcon type={ct.key} />
              {ct.label}
            </button>
          ))}
        </div>

        {/* Results count */}
        {!loading && (
          <p className="text-sm text-muted-foreground mb-4">
            {total === 0 ? t("ui.noEntriesFound", "No entries found.") : `${total} ${total === 1 ? "entry" : "entries"}`}
            {q && t("ui.for_43540a", "for \"{{v1}}\"", { v1: q })}
          </p>
        )}

        {/* Entry Grid */}
        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-64 rounded-2xl" />
            ))}
          </div>
        ) : loadError ? (
          <div role="alert" className="text-center py-24">
            <BookOpen className="w-12 h-12 text-muted-foreground/30 mx-auto mb-4" />
            <p className="text-lg font-medium">{loadError}</p>
            <Button
              className="mt-4 min-h-11"
              onClick={() => fetchEntries({ page: 1, category, contentType, q })}
            >
              {t("common.retry", "Retry")}
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <div className="text-center py-24">
            <BookOpen className="w-12 h-12 text-muted-foreground/30 mx-auto mb-4" />
            <p className="text-lg font-medium">{t("ui.noEntriesFound", "No entries found.")}</p>
            <p className="text-muted-foreground text-sm mt-1">
              {t("ui.beTheFirstToContributeTo", "Be the first to contribute to this category.")}
            </p>
            <Button asChild className="mt-4">
              <Link href="/library/new">{t("library.contribute", "Add to Library")}</Link>
            </Button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {entries.map(entry => (
                <Link
                  key={entry.id}
                  href={`/library/${entry.slug}`}
                  className="group flex flex-col bg-card border border-border rounded-2xl overflow-hidden hover:border-primary/40 hover:shadow-md transition-all"
                >
                  {entry.thumbnailUrl ? (
                    <img
                      src={entry.thumbnailUrl}
                      alt={entry.title}
                      className="w-full h-40 object-cover"
                    />
                  ) : (
                    <div className="w-full h-40 bg-gradient-to-br from-primary/10 to-primary/5 flex items-center justify-center">
                      <ContentTypeIcon type={entry.contentType} />
                    </div>
                  )}
                  <div className="flex flex-col flex-1 p-4 gap-3">
                    {/* Badges */}
                    <div className="flex items-center gap-2 flex-wrap">
                      {entry.isFeatured && (
                        <Badge className="bg-amber-500/15 text-amber-600 dark:text-amber-400 border-0 text-[10px]">
                          {t("ui.featured", "⭐ Featured")}
                        </Badge>
                      )}
                      <Badge variant="secondary" className="text-[10px] gap-1">
                        <ContentTypeIcon type={entry.contentType} />
                        {CONTENT_TYPES.find(c => c.key === entry.contentType)?.label ?? entry.contentType}
                      </Badge>
                    </div>

                    {/* Title */}
                    <h3 className="font-semibold leading-snug line-clamp-2 group-hover:text-primary transition-colors">
                      {entry.title}
                    </h3>
                    <p className="text-sm text-muted-foreground line-clamp-2">{entry.summary}</p>

                    <div className="mt-auto flex items-center justify-between pt-2 border-t border-border">
                      {/* Author */}
                      <div className="flex items-center gap-1.5">
                        <Avatar className="h-5 w-5">
                          {entry.authorAvatarUrl && (
                            <AvatarImage src={entry.authorAvatarUrl} alt={entry.authorDisplayName} />
                          )}
                          <AvatarFallback className="text-[8px]">
                            {getInitials(entry.authorDisplayName || entry.authorUsername)}
                          </AvatarFallback>
                        </Avatar>
                        <span className="text-xs text-muted-foreground truncate max-w-[100px]">
                          {entry.authorDisplayName || entry.authorUsername}
                        </span>
                        <AiBadge isAi={resolveIsAi(entry)} />
                      </div>

                      {/* Stats */}
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span className="flex items-center gap-0.5">
                          <Eye className="w-3 h-3" /> {entry.viewCount}
                        </span>
                        <span className="flex items-center gap-0.5">
                          <Bookmark className="w-3 h-3" /> {entry.saveCount}
                        </span>
                      </div>
                    </div>
                    <LicenseBadge license={entry.license} />
                  </div>
                </Link>
              ))}
            </div>

            {hasMore && (
              <div className="text-center mt-8">
                <Button
                  variant="outline"
                  onClick={loadMore}
                  disabled={loadingMore}
                  className="gap-2"
                >
                  {loadingMore ? t("common.loading", "Loading...") : (
                    <>{t("common.loadMore", "Load more")} <ChevronDown className="w-4 h-4" /></>
                  )}
                </Button>
              </div>
            )}
          </>
        )}
        </>)}
      </div>
    </AppLayout>
  );
}
