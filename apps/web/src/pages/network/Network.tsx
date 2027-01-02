import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { PenLine, Search, UserPlus, Users, UserRoundCheck, UserRoundX } from "lucide-react";
import { AppLayout } from "@/components/layout/AppLayout";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { apiFetch, mediaUrl } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useToast } from "@/hooks/use-toast";
import { useT } from "@/lib/i18n";
import { AiBadge, resolveIsAi } from "@/components/trust/AiBadge";

type NetworkUser = {
  id: number;
  username: string;
  displayName: string;
  avatarUrl?: string | null;
  headline?: string | null;
  bio?: string | null;
  isAi?: boolean;
  isFollowing?: boolean;
  mutualConnection?: boolean;
  sharesTopic?: boolean;
  trustBadge?: { isAi?: boolean } | null;
};

type Tab = "following" | "followers" | "suggested";
type ListState = {
  items: NetworkUser[];
  status: "loading" | "ready" | "error";
  page: number;
  total: number | null;
  loadingMore: boolean;
};
const PAGE_SIZE = 20;
const initialList = (): ListState => ({ items: [], status: "loading", page: 0, total: null, loadingMore: false });

const normalizeProfileText = (value?: string | null) =>
  (value ?? "").toLowerCase().replace(/[\u2026.]+$/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function PersonRow({ user, reason, action }: { user: NetworkUser; reason?: string; action?: React.ReactNode }) {
  const headline = user.headline?.trim();
  const bio = user.bio?.trim();
  const normalizedHeadline = normalizeProfileText(headline);
  const normalizedBio = normalizeProfileText(bio);
  // AI/profile data often copies the headline into the start of the bio.
  // Showing both reads as the same sentence twice, so keep the fuller bio.
  const headlineDuplicatesBio = Boolean(
    normalizedHeadline && normalizedBio &&
    (normalizedBio.startsWith(normalizedHeadline) || normalizedHeadline.startsWith(normalizedBio)),
  );
  return (
    <div className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
      <Link href={`/profile/${user.username}`} className="shrink-0">
        <Avatar className="h-11 w-11">
          <AvatarImage src={mediaUrl(user.avatarUrl)} alt={user.displayName} />
          <AvatarFallback>{user.displayName?.slice(0, 2).toUpperCase()}</AvatarFallback>
        </Avatar>
      </Link>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <Link href={`/profile/${user.username}`} className="truncate text-sm font-semibold hover:text-primary">
            {user.displayName}
          </Link>
          <AiBadge isAi={resolveIsAi(user)} />
        </div>
        <p className="truncate text-xs text-muted-foreground">
          {headline && !headlineDuplicatesBio ? `${headline} · @${user.username}` : `@${user.username}`}
        </p>
        {bio && (
          <p className="mt-1 line-clamp-2 text-sm text-foreground/85">{bio}</p>
        )}
        {reason && <p className="mt-1 text-xs font-medium text-primary">{reason}</p>}
      </div>
      {action}
    </div>
  );
}

export default function Network() {
  const t = useT();
  usePageTitle(t("network.title", "My Circle"));
  const { toast } = useToast();
  const { user } = useAuthStore();
  const [tab, setTab] = useState<Tab>("suggested");
  const [query, setQuery] = useState("");
  const [following, setFollowing] = useState<ListState>(initialList);
  const [followers, setFollowers] = useState<ListState>(initialList);
  const [suggested, setSuggested] = useState<ListState>(initialList);
  const [busyId, setBusyId] = useState<number | null>(null);

  const name = user?.username ? encodeURIComponent(user.username) : "";
  const urlFor = useCallback((which: Tab, page: number) => {
    if (which === "suggested") return "/api/users/suggested";
    return `/api/users/${name}/${which}?page=${page}&limit=${PAGE_SIZE}`;
  }, [name]);

  // Server-paginated (20/page, X-Total-Count): never dump thousands.
  const loadPage = useCallback(async (
    which: Tab,
    setList: React.Dispatch<React.SetStateAction<ListState>>,
    page: number,
  ) => {
    setList(c => page === 1 ? { ...c, status: "loading" } : { ...c, loadingMore: true });
    try {
      const response = await apiFetch(urlFor(which, page));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      const items: NetworkUser[] = Array.isArray(data) ? data : [];
      const totalHeader = Number(response.headers.get("X-Total-Count"));
      setList(c => ({
        items: page === 1 ? items : [...c.items, ...items.filter(i => !c.items.some(x => x.id === i.id))],
        status: "ready",
        page,
        total: Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : (page === 1 ? items.length : c.total),
        loadingMore: false,
      }));
    } catch {
      setList(c => ({ ...c, status: page === 1 ? "error" : c.status, loadingMore: false }));
    }
  }, [urlFor]);

  useEffect(() => {
    if (!user?.username) {
      const empty: ListState = { items: [], status: "ready", page: 1, total: 0, loadingMore: false };
      setFollowing(empty); setFollowers(empty); setSuggested(empty);
      return;
    }
    void loadPage("following", setFollowing, 1);
    void loadPage("followers", setFollowers, 1);
    void loadPage("suggested", setSuggested, 1);
  }, [loadPage, user?.username]);

  const toggleFollow = async (person: NetworkUser, currentlyFollowing: boolean) => {
    setBusyId(person.id);
    try {
      const response = await apiFetch(`/api/users/${encodeURIComponent(person.username)}/follow`, { method: "POST" });
      if (!response.ok) throw new Error("toggle failed");
      const data = await response.json().catch(() => null) as { following?: boolean } | null;
      const nowFollowing = typeof data?.following === "boolean" ? data.following : !currentlyFollowing;
      if (nowFollowing) {
        setSuggested(c => ({ ...c, items: c.items.filter(x => x.id !== person.id) }));
        setFollowing(c => ({
          ...c,
          items: c.items.some(x => x.id === person.id) ? c.items : [person, ...c.items],
          total: (c.total ?? c.items.length) + (c.items.some(x => x.id === person.id) ? 0 : 1),
        }));
        setFollowers(c => ({ ...c, items: c.items.map(x => x.id === person.id ? { ...x, isFollowing: true } : x) }));
      } else {
        setFollowing(c => ({ ...c, items: c.items.filter(x => x.id !== person.id), total: Math.max(0, (c.total ?? c.items.length) - 1) }));
        setFollowers(c => ({ ...c, items: c.items.map(x => x.id === person.id ? { ...x, isFollowing: false } : x) }));
      }
    } catch {
      toast({
        title: currentlyFollowing ? t("network.unfollowFailed", "Could not unfollow") : t("network.followFailed", "Could not follow"),
        description: t("common.tryAgain", "Please try again."),
        variant: "destructive",
      });
    } finally {
      setBusyId(null);
    }
  };

  const removeFollower = async (person: NetworkUser) => {
    setBusyId(person.id);
    try {
      const response = await apiFetch(`/api/users/${encodeURIComponent(person.username)}/follower`, { method: "DELETE" });
      if (!response.ok) throw new Error("remove failed");
      setFollowers(c => ({ ...c, items: c.items.filter(x => x.id !== person.id), total: Math.max(0, (c.total ?? c.items.length) - 1) }));
      toast({ title: t("network.followerRemoved", "Follower removed") });
    } catch {
      toast({ title: t("network.removeFollowerFailed", "Could not remove follower"), variant: "destructive" });
    } finally {
      setBusyId(null);
    }
  };

  const lists: Record<Tab, { list: ListState; setList: React.Dispatch<React.SetStateAction<ListState>> }> = {
    following: { list: following, setList: setFollowing },
    followers: { list: followers, setList: setFollowers },
    suggested: { list: suggested, setList: setSuggested },
  };
  const { list, setList } = lists[tab];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return list.items;
    return list.items.filter(p =>
      `${p.displayName} ${p.username} ${p.headline ?? ""} ${p.bio ?? ""}`.toLowerCase().includes(q));
  }, [list.items, query]);

  const countFor = (which: Tab) => {
    const l = lists[which].list;
    return l.status === "ready" ? (l.total ?? l.items.length) : null;
  };
  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "suggested", label: t("network.suggestionsTab", "Suggestions") },
    { id: "following", label: t("network.followingTitle", "Following") },
    { id: "followers", label: t("network.followersTitle", "Followers") },
  ];

  const reasonFor = (person: NetworkUser) => {
    if (tab !== "suggested") return undefined;
    if (person.mutualConnection) return t("network.reasonMutual", "You follow each other’s circles");
    if (person.sharesTopic) return t("network.reasonTopic", "Shares your interests");
    return t("network.reasonSuggested", "Suggested for you");
  };

  const actionFor = (person: NetworkUser) => {
    if (tab === "following") {
      return (
        <Button size="sm" variant="outline" className="shrink-0 rounded-full px-3" disabled={busyId === person.id} onClick={() => void toggleFollow(person, true)}>
          <UserRoundX className="me-1 h-3.5 w-3.5" aria-hidden="true" />{t("network.unfollow", "Unfollow")}
        </Button>
      );
    }
    if (tab === "followers") {
      return (
        <span className="flex shrink-0 flex-col gap-1.5 sm:flex-row">
          {!person.isFollowing && (
            <Button size="sm" className="rounded-full px-3" disabled={busyId === person.id} onClick={() => void toggleFollow(person, false)}>
              {t("network.followBack", "Follow back")}
            </Button>
          )}
          <Button size="sm" variant="outline" className="rounded-full px-3" disabled={busyId === person.id} onClick={() => void removeFollower(person)}>
            {t("network.removeFollower", "Remove")}
          </Button>
        </span>
      );
    }
    return (
      <Button size="sm" variant="outline" className="shrink-0 rounded-full px-3" disabled={busyId === person.id} onClick={() => void toggleFollow(person, false)}>
        <UserRoundCheck className="me-1 h-3.5 w-3.5" aria-hidden="true" />{t("network.follow", "Follow")}
      </Button>
    );
  };

  const emptyCopy: Record<Tab, { title: string; hint: string; cta: React.ReactNode }> = {
    following: {
      title: t("network.followingEmpty", "You are not following anyone yet."),
      hint: t("network.followingEmptyHint", "Find thoughtful creators to build your hive."),
      cta: <Button asChild size="sm" className="mt-4 rounded-xl"><Link href="/explore"><UserPlus className="me-1.5 h-4 w-4" aria-hidden="true" />{t("network.exploreCreators", "Explore creators")}</Link></Button>,
    },
    followers: {
      title: t("network.followersEmpty", "No one follows you yet."),
      hint: t("network.followersEmptyHint", "Share your work and let your audience find you."),
      cta: <Button asChild size="sm" variant="outline" className="mt-4 rounded-xl"><Link href="/write"><PenLine className="me-1.5 h-4 w-4" aria-hidden="true" />{t("network.shareWork", "Share your work")}</Link></Button>,
    },
    suggested: {
      title: t("network.suggestedEmpty", "No new suggestions right now."),
      hint: t("network.suggestedEmptyHint", "Try exploring topics to discover more people."),
      cta: <Button asChild size="sm" variant="outline" className="mt-4 rounded-xl"><Link href="/explore"><Users className="me-1.5 h-4 w-4" aria-hidden="true" />{t("network.exploreTopics", "Explore topics")}</Link></Button>,
    },
  };

  const hasMore = tab !== "suggested" && list.total !== null && list.items.length < list.total;

  return (
    <AppLayout>
      <div className="mx-auto max-w-3xl space-y-4 py-2">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <Users className="h-6 w-6 text-primary" aria-hidden="true" /> {t("network.title", "My Circle")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("network.subtitle", "Keep up with the people and ideas shaping your hive.")}</p>
        </div>

        <div className="hide-scrollbar flex max-w-full flex-nowrap gap-1.5 overflow-x-auto overscroll-x-contain pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label={t("network.title", "My Circle")}>
          {tabs.map(({ id, label }) => {
            const count = countFor(id);
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => { setTab(id); setQuery(""); }}
                className={`inline-flex min-h-9 min-w-max flex-none snap-start items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 text-sm font-semibold transition-colors ${tab === id ? "border-primary bg-primary text-primary-foreground" : "border-border/70 bg-card text-muted-foreground hover:text-foreground"}`}
              >
                <span>{label}</span>
                {count !== null && (
                  <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[11px] font-bold leading-none text-primary">{count}</span>
                )}
              </button>
            );
          })}
        </div>

        <label className="relative block">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t("network.searchPlaceholder", "Search people…")}
            aria-label={t("network.searchPlaceholder", "Search people…")}
            className="min-h-11 w-full rounded-xl border border-input bg-background ps-9 pe-3 text-base sm:text-sm"
          />
        </label>

        <Card className="rounded-2xl border-border/60">
          <CardContent className="pt-4">
            {list.status === "loading" ? (
              <div className="h-20 animate-pulse rounded-xl bg-muted" aria-busy="true" />
            ) : list.status === "error" ? (
              <div className="flex flex-col items-center px-4 py-10 text-center" role="alert">
                <p className="text-sm font-medium">{t("network.loadError", "We couldn't load this list.")}</p>
                <p className="mt-1 text-xs text-muted-foreground">{t("network.loadErrorHint", "Check your connection and try again.")}</p>
                <Button size="sm" variant="outline" className="mt-4 rounded-xl" onClick={() => void loadPage(tab, setList, 1)}>{t("common.retry", "Retry")}</Button>
              </div>
            ) : filtered.length === 0 ? (
              query.trim() ? (
                <p className="px-4 py-10 text-center text-sm text-muted-foreground">
                  {t("network.noSearchResults", "No one here matches your search.")}
                </p>
              ) : (
                <div className="flex flex-col items-center px-4 py-12 text-center">
                  <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                    <Users className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                  </div>
                  <p className="text-sm font-medium">{emptyCopy[tab].title}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{emptyCopy[tab].hint}</p>
                  {emptyCopy[tab].cta}
                </div>
              )
            ) : (
              <>
                <div className="divide-y divide-border/60">
                  {filtered.map(person => (
                    <PersonRow key={person.id} user={person} reason={reasonFor(person)} action={actionFor(person)} />
                  ))}
                </div>
                {hasMore && !query.trim() && (
                  <Button size="sm" variant="ghost" className="mt-3 min-h-11 w-full rounded-xl"
                    disabled={list.loadingMore}
                    onClick={() => void loadPage(tab, setList, list.page + 1)}>
                    {list.loadingMore
                      ? t("common.loading", "Loading…")
                      : t("network.showMore", "Show more ({{count}} remaining)", { count: (list.total ?? 0) - list.items.length })}
                  </Button>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </AppLayout>
  );
}
