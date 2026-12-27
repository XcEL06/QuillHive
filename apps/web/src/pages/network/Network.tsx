import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { PenLine, UserPlus, Users, UserRoundCheck, UserRoundX } from "lucide-react";
import { AppLayout } from "@/components/layout/AppLayout";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
  isAi?: boolean;
  trustBadge?: { isAi?: boolean } | null;
};

type ListState = { items: NetworkUser[]; status: "loading" | "ready" | "error"; visible: number };
const PAGE_SIZE = 20;
const initialList = (): ListState => ({ items: [], status: "loading", visible: PAGE_SIZE });

function PersonRow({ user, action }: { user: NetworkUser; action?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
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
        <p className="truncate text-xs text-muted-foreground">{user.headline || `@${user.username}`}</p>
      </div>
      {action}
    </div>
  );
}

export default function Network() {
  const t = useT();
  usePageTitle(t("network.title", "My Network"));
  const { toast } = useToast();
  const { user } = useAuthStore();
  const [following, setFollowing] = useState<ListState>(initialList);
  const [followers, setFollowers] = useState<ListState>(initialList);
  const [suggested, setSuggested] = useState<ListState>(initialList);
  const [busyId, setBusyId] = useState<number | null>(null);

  // Each list loads (and fails) independently: one broken endpoint must not
  // blank the others or masquerade as an empty list.
  const loadList = useCallback(async (url: string, setList: React.Dispatch<React.SetStateAction<ListState>>) => {
    setList(current => ({ ...current, status: "loading" }));
    try {
      const response = await apiFetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      setList({ items: Array.isArray(data) ? data : [], status: "ready", visible: PAGE_SIZE });
    } catch {
      setList(current => ({ ...current, status: "error" }));
    }
  }, []);

  useEffect(() => {
    if (!user?.username) {
      // Session still resolving / signed out: never spin forever.
      const empty: ListState = { items: [], status: "ready", visible: PAGE_SIZE };
      setFollowing(empty); setFollowers(empty); setSuggested(empty);
      return;
    }
    const name = encodeURIComponent(user.username);
    void loadList(`/api/users/${name}/following`, setFollowing);
    void loadList(`/api/users/${name}/followers`, setFollowers);
    void loadList("/api/users/suggested", setSuggested);
  }, [loadList, user?.username]);

  // POST /api/users/:username/follow toggles follow state server-side.
  const toggleFollow = async (person: NetworkUser, currentlyFollowing: boolean) => {
    setBusyId(person.id);
    try {
      const response = await apiFetch(`/api/users/${encodeURIComponent(person.username)}/follow`, { method: "POST" });
      if (!response.ok) throw new Error("toggle failed");
      const data = await response.json().catch(() => null) as { following?: boolean } | null;
      const nowFollowing = typeof data?.following === "boolean" ? data.following : !currentlyFollowing;
      if (nowFollowing) {
        setSuggested(c => ({ ...c, items: c.items.filter(x => x.id !== person.id) }));
        setFollowing(c => ({ ...c, items: c.items.some(x => x.id === person.id) ? c.items : [person, ...c.items] }));
      } else {
        setFollowing(c => ({ ...c, items: c.items.filter(x => x.id !== person.id) }));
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

  const renderList = (
    list: ListState,
    setList: React.Dispatch<React.SetStateAction<ListState>>,
    retry: () => void,
    empty: React.ReactNode,
    actionFor?: (person: NetworkUser) => React.ReactNode,
  ) => {
    if (list.status === "loading") return <div className="h-20 animate-pulse rounded-xl bg-muted" aria-busy="true" />;
    if (list.status === "error") {
      return (
        <div className="flex flex-col items-center px-4 py-10 text-center" role="alert">
          <p className="text-sm font-medium">{t("network.loadError", "We couldn't load this list.")}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t("network.loadErrorHint", "Check your connection and try again.")}</p>
          <Button size="sm" variant="outline" className="mt-4 rounded-xl" onClick={retry}>{t("common.retry", "Retry")}</Button>
        </div>
      );
    }
    if (list.items.length === 0) return empty;
    return (
      <>
        <div className="divide-y divide-border/60">
          {list.items.slice(0, list.visible).map(person => (
            <PersonRow key={person.id} user={person} action={actionFor?.(person)} />
          ))}
        </div>
        {list.items.length > list.visible && (
          <Button size="sm" variant="ghost" className="mt-3 w-full rounded-xl"
            onClick={() => setList(c => ({ ...c, visible: c.visible + PAGE_SIZE }))}>
            {t("network.showMore", "Show more ({{count}} remaining)", { count: list.items.length - list.visible })}
          </Button>
        )}
      </>
    );
  };

  const emptyState = (icon: React.ReactNode, title: string, hint: string, cta: React.ReactNode) => (
    <div className="flex flex-col items-center px-4 py-12 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-muted">{icon}</div>
      <p className="text-sm font-medium">{title}</p>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
      {cta}
    </div>
  );
  const countLabel = (list: ListState) => (list.status === "ready" ? ` (${list.items.length})` : "");
  const name = user?.username ? encodeURIComponent(user.username) : "";

  return (
    <AppLayout>
      <div className="mx-auto max-w-4xl space-y-6 py-2">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-serif font-bold">
            <Users className="h-6 w-6 text-primary" aria-hidden="true" /> {t("network.title", "My Network")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("network.subtitle", "Keep up with the people and ideas shaping your hive.")}</p>
        </div>
        <div className="grid gap-6 lg:grid-cols-2">
          <Card className="rounded-2xl border-border/60">
            <CardHeader><CardTitle className="text-lg">{t("network.followingTitle", "People you follow")}{countLabel(following)}</CardTitle></CardHeader>
            <CardContent>
              {renderList(following, setFollowing, () => void loadList(`/api/users/${name}/following`, setFollowing),
                emptyState(<UserPlus className="h-5 w-5 text-muted-foreground" aria-hidden="true" />,
                  t("network.followingEmpty", "You are not following anyone yet."),
                  t("network.followingEmptyHint", "Find thoughtful creators to build your hive."),
                  <Button asChild size="sm" className="mt-4 rounded-xl"><Link href="/explore"><UserPlus className="me-1.5 h-4 w-4" aria-hidden="true" />{t("network.exploreCreators", "Explore creators")}</Link></Button>),
                person => (
                  <Button size="sm" variant="outline" className="shrink-0 rounded-lg" disabled={busyId === person.id} onClick={() => void toggleFollow(person, true)}>
                    <UserRoundX className="me-1.5 h-4 w-4" aria-hidden="true" />{t("network.unfollow", "Unfollow")}
                  </Button>
                ))}
            </CardContent>
          </Card>
          <Card className="rounded-2xl border-border/60">
            <CardHeader><CardTitle className="text-lg">{t("network.followersTitle", "People who follow you")}{countLabel(followers)}</CardTitle></CardHeader>
            <CardContent>
              {renderList(followers, setFollowers, () => void loadList(`/api/users/${name}/followers`, setFollowers),
                emptyState(<Users className="h-5 w-5 text-muted-foreground" aria-hidden="true" />,
                  t("network.followersEmpty", "No one follows you yet."),
                  t("network.followersEmptyHint", "Share your work and let your audience find you."),
                  <Button asChild size="sm" variant="outline" className="mt-4 rounded-xl"><Link href="/write"><PenLine className="me-1.5 h-4 w-4" aria-hidden="true" />{t("network.shareWork", "Share your work")}</Link></Button>))}
            </CardContent>
          </Card>
        </div>
        <Card className="rounded-2xl border-border/60">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg"><UserPlus className="h-5 w-5 text-primary" aria-hidden="true" /> {t("network.suggestedTitle", "Suggested for you")}</CardTitle>
          </CardHeader>
          <CardContent>
            {renderList(suggested, setSuggested, () => void loadList("/api/users/suggested", setSuggested),
              emptyState(<UserRoundCheck className="h-5 w-5 text-muted-foreground" aria-hidden="true" />,
                t("network.suggestedEmpty", "No new suggestions right now."),
                t("network.suggestedEmptyHint", "Try exploring topics to discover more people."),
                <Button asChild size="sm" variant="outline" className="mt-4 rounded-xl"><Link href="/explore"><Users className="me-1.5 h-4 w-4" aria-hidden="true" />{t("network.exploreTopics", "Explore topics")}</Link></Button>),
              person => (
                <Button size="sm" variant="outline" className="shrink-0 rounded-lg" disabled={busyId === person.id} onClick={() => void toggleFollow(person, false)}>
                  <UserRoundCheck className="me-1.5 h-4 w-4" aria-hidden="true" />{t("network.follow", "Follow")}
                </Button>
              ))}
          </CardContent>
        </Card>
      </div>
    </AppLayout>
  );
}
