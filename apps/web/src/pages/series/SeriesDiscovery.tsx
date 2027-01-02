import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { BellRing, BookOpen, Compass, Loader2, RefreshCw, Users } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { AiBadge, resolveIsAi } from "@/components/trust/AiBadge";
import { useToast } from "@/hooks/use-toast";
import { apiFetch } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { getInitials } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

/**
 * Series discovery: series by other creators worth following.
 *
 * Endpoint contract (backend landing concurrently; degrades gracefully):
 *   GET    /api/series/discover   -> [] | { series: [...] } | { items: [...] }
 *          fallbacks: /api/series/discovery, /api/series/explore
 *          Row fields are read defensively: id, title, description,
 *          coverImage, postCount/partsCount, followerCount, isFollowing,
 *          author{...} or authorUsername/authorDisplayName/authorAvatarUrl,
 *          userId/authorId, latestPartAt/updatedAt.
 *   POST   /api/series/:id/follow    -> { following: true }  (existing)
 *   DELETE /api/series/:id/follow    -> { following: false } (existing)
 * Following a series is what subscribes the reader to new-part
 * notifications; the copy says so plainly instead of implying otherwise.
 */

export interface DiscoverSeries {
  id: number;
  title: string;
  description?: string | null;
  coverImage?: string | null;
  postCount?: number;
  partsCount?: number;
  followerCount?: number;
  isFollowing?: boolean;
  userId?: number;
  authorId?: number;
  authorUsername?: string;
  authorDisplayName?: string;
  authorAvatarUrl?: string | null;
  authorIsAi?: boolean;
  author?: {
    id?: number;
    username?: string;
    displayName?: string;
    avatarUrl?: string | null;
    isAi?: boolean;
  } | null;
  latestPartAt?: string | null;
  updatedAt?: string;
  [key: string]: unknown;
}

export function asSeriesList(payload: unknown): DiscoverSeries[] {
  if (Array.isArray(payload)) return payload as DiscoverSeries[];
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    for (const key of ["series", "items", "results", "discover"]) {
      if (Array.isArray(record[key])) return record[key] as DiscoverSeries[];
    }
  }
  return [];
}

export function seriesAuthor(series: DiscoverSeries): {
  id?: number; username?: string; displayName?: string; avatarUrl?: string | null;
} {
  return {
    id: series.author?.id ?? series.authorId ?? series.userId,
    username: series.author?.username ?? series.authorUsername,
    displayName: series.author?.displayName ?? series.authorDisplayName,
    avatarUrl: series.author?.avatarUrl ?? series.authorAvatarUrl ?? null,
  };
}

const DISCOVERY_PATHS = ["/api/series/discover", "/api/series/discovery", "/api/series/explore"];

type LoadState =
  | { kind: "loading" }
  | { kind: "error"; message: string; unavailable: boolean }
  | { kind: "ready"; rows: DiscoverSeries[] };

export function SeriesDiscovery() {
  const t = useT();
  const { toast } = useToast();
  const { user, isAuthenticated } = useAuthStore();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [actingId, setActingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setState({ kind: "loading" });
    let lastStatus = 0;
    let lastMessage = "";
    for (const path of DISCOVERY_PATHS) {
      try {
        const res = await apiFetch(path);
        lastStatus = res.status;
        if (res.ok) {
          const data = await res.json().catch(() => null);
          setState({ kind: "ready", rows: asSeriesList(data) });
          return;
        }
        const data = await res.json().catch(() => null);
        lastMessage = typeof data?.error === "string" ? data.error : "";
        if (![404, 405, 501].includes(res.status)) break;
      } catch {
        lastStatus = 0;
        break;
      }
    }
    const unavailable = [404, 405, 501].includes(lastStatus);
    setState({
      kind: "error",
      unavailable,
      message: unavailable
        ? t("series.discoverUnavailable", "Series discovery is not available yet. Series you follow will still notify you about new parts.")
        : lastMessage || t("series.discoverFailed", "Could not load series to discover."),
    });
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  async function toggleFollow(series: DiscoverSeries) {
    if (!isAuthenticated) {
      toast({ title: t("series.signInToFollow", "Sign in to follow a series and get new-part notifications."), variant: "destructive" });
      return;
    }
    setActingId(series.id);
    try {
      const res = await apiFetch(`/api/series/${series.id}/follow`, {
        method: series.isFollowing ? "DELETE" : "POST",
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : t("ui.requestFailed", "Request failed ({{v1}})", { v1: res.status }));
      const following = typeof data?.following === "boolean" ? data.following : !series.isFollowing;
      setState((prev) => prev.kind === "ready"
        ? {
            kind: "ready",
            rows: prev.rows.map((row) => row.id === series.id
              ? {
                  ...row,
                  isFollowing: following,
                  followerCount: Math.max(0, (row.followerCount ?? 0) + (following ? 1 : -1)),
                }
              : row),
          }
        : prev);
      toast({
        title: following
          ? t("series.followingToast", "Following, we will notify you when a new part is published.")
          : t("series.unfollowedToast", "Unfollowed. You will no longer get new-part notifications for this series."),
      });
    } catch (error) {
      toast({
        title: t("series.followFailed", "Could not update your follow."),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
    } finally {
      setActingId(null);
    }
  }

  return (
    <section aria-labelledby="series-discover-heading" className="space-y-3">
      <div>
        <h2 id="series-discover-heading" className="flex items-center gap-2 text-xl font-bold">
          <Compass className="h-5 w-5 text-primary" aria-hidden="true" />
          {t("series.discoverTitle", "Discover series")}
        </h2>
        <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
          <BellRing className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t("series.discoverSubtitle", "Follow a series to be notified when a new part is published.")}
        </p>
      </div>

      {state.kind === "loading" && (
        <div className="space-y-3" aria-busy="true" aria-label={t("common.loading", "Loading…")}>
          {[1, 2, 3].map((i) => <Skeleton key={i} className="h-24 rounded-2xl" />)}
        </div>
      )}

      {state.kind === "error" && (
        <div role="alert" className="rounded-2xl border border-dashed border-border px-4 py-10 text-center">
          <BookOpen className="mx-auto mb-3 h-9 w-9 text-muted-foreground/40" aria-hidden="true" />
          <p className="text-sm text-muted-foreground">{state.message}</p>
          {!state.unavailable && (
            <Button type="button" variant="outline" size="sm" className="mt-4 min-h-11 gap-1.5" onClick={() => void load()}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              {t("common.retry", "Retry")}
            </Button>
          )}
        </div>
      )}

      {state.kind === "ready" && state.rows.length === 0 && (
        <div className="rounded-2xl border border-dashed border-border px-4 py-10 text-center">
          <BookOpen className="mx-auto mb-3 h-9 w-9 text-muted-foreground/40" aria-hidden="true" />
          <p className="text-sm text-muted-foreground">
            {t("series.discoverEmpty", "No series to discover yet. When creators publish multi-part series, they will show up here.")}
          </p>
        </div>
      )}

      {state.kind === "ready" && state.rows.map((series) => {
        const author = seriesAuthor(series);
        const isOwn = !!user && author.id !== undefined && author.id === user.id;
        const parts = series.postCount ?? series.partsCount;
        return (
          <Card key={series.id} className="rounded-2xl border-border/60">
            <CardContent className="flex items-start gap-4 p-4 sm:p-5">
              {series.coverImage ? (
                <img src={series.coverImage} alt="" className="h-16 w-16 shrink-0 rounded-xl object-cover" />
              ) : (
                <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl bg-primary/10">
                  <BookOpen className="h-6 w-6 text-primary" aria-hidden="true" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <Link href={`/series/${series.id}`} className="font-semibold hover:underline">
                  {series.title}
                </Link>
                {series.description && (
                  <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{series.description}</p>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {(author.displayName || author.username) && (
                    <span className="inline-flex items-center gap-1.5">
                      <Avatar className="h-5 w-5">
                        {author.avatarUrl && <AvatarImage src={author.avatarUrl} alt="" />}
                        <AvatarFallback className="text-[8px]">
                          {getInitials(author.displayName || author.username || "?")}
                        </AvatarFallback>
                      </Avatar>
                      {author.username ? (
                        <Link href={`/profile/${author.username}`} className="hover:underline">
                          {author.displayName || author.username}
                        </Link>
                      ) : (
                        author.displayName
                      )}
                      <AiBadge isAi={resolveIsAi(series, series.author)} />
                    </span>
                  )}
                  {parts !== undefined && (
                    <span>{parts} {t("series.parts", "parts")}</span>
                  )}
                  {series.followerCount !== undefined && (
                    <span className="inline-flex items-center gap-1">
                      <Users className="h-3 w-3" aria-hidden="true" />
                      {series.followerCount}
                    </span>
                  )}
                </div>
              </div>
              {!isOwn && (
                <Button
                  type="button"
                  variant={series.isFollowing ? "secondary" : "outline"}
                  size="sm"
                  className="min-h-11 shrink-0"
                  disabled={actingId === series.id}
                  aria-pressed={!!series.isFollowing}
                  aria-label={`${series.isFollowing
                    ? t("common.following", "Following")
                    : t("series.follow", "Follow series")}: ${series.title}`}
                  onClick={() => void toggleFollow(series)}
                >
                  {actingId === series.id && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  {series.isFollowing ? t("common.following", "Following") : t("series.follow", "Follow series")}
                </Button>
              )}
            </CardContent>
          </Card>
        );
      })}
    </section>
  );
}
