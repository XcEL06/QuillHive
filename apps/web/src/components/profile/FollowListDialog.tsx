import { useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { apiFetch, getApiErrorMessage } from '@/lib/api';
import { AiBadge, resolveIsAi } from '@/components/trust/AiBadge';
import { useT } from "@/lib/i18n";

type FollowUser = {
  id: number;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  isAi?: boolean;
};

export function FollowListDialog({
  username,
  direction,
  open,
  onOpenChange,
}: {
  username: string;
  direction: 'followers' | 'following';
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const [users, setUsers] = useState<FollowUser[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (nextPage = 1) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/users/${encodeURIComponent(username)}/${direction}?page=${nextPage}&limit=50`);
      if (!res.ok) throw new Error(await getApiErrorMessage(res, t("profile.couldNotLoad", "Could not load {{v1}}.", { v1: direction })));
      const rows = (await res.json()) as FollowUser[];
      setUsers((prev) => nextPage === 1 ? rows : [...prev, ...rows.filter((r) => !prev.some((p) => p.id === r.id))]);
      setPage(nextPage);
      setHasMore(res.headers.get('x-has-more') === 'true');
    } catch (err) {
      setError(err instanceof Error ? err.message : t("ui.couldNotLoad", "Could not load {{v1}}.", { v1: direction }));
    } finally {
      setLoading(false);
    }
  }, [username, direction]);

  useEffect(() => { if (open) void load(1); }, [open, load]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="capitalize">{direction}</DialogTitle>
        </DialogHeader>
        {loading && users.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">{t("settings.loading", "Loading…")}</p>}
        {!loading && error && users.length === 0 && (
          <div className="py-8 text-center" role="alert">
            <p className="text-sm text-muted-foreground">{error}</p>
            <Button type="button" variant="outline" size="sm" className="mt-4 rounded-lg" onClick={() => void load(1)}>{t("common.retry", "Retry")}</Button>
          </div>
        )}
        {!loading && !error && users.length === 0 && (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {direction === 'followers' ? t("ui.noFollowersYet", "No followers yet.") : t("ui.notFollowingAnyoneYet", "Not following anyone yet.")}
          </p>
        )}
        <ul className="max-h-96 divide-y divide-border overflow-y-auto">
          {users.map((person) => (
            <li key={person.id}>
              <Link
                href={`/u/${encodeURIComponent(person.username)}`}
                onClick={() => onOpenChange(false)}
                className="flex items-center gap-3 rounded-md px-2 py-2.5 hover:bg-muted/40"
              >
                <Avatar className="h-9 w-9">
                  <AvatarImage src={person.avatarUrl || ''} />
                  <AvatarFallback className="text-xs">{(person.displayName || person.username).slice(0, 2).toUpperCase()}</AvatarFallback>
                </Avatar>
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 truncate text-sm font-medium">
                    {person.displayName || person.username}
                    <AiBadge isAi={resolveIsAi(person)} />
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">@{person.username}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {hasMore && (
          <div className="text-center">
            <Button type="button" variant="outline" size="sm" className="rounded-lg" disabled={loading} onClick={() => void load(page + 1)}>
              {loading ? t("settings.loading", "Loading…") : t("common.loadMore", "Load more")}
            </Button>
            {error && <p className="mt-2 text-xs text-destructive" role="alert">{error}</p>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
