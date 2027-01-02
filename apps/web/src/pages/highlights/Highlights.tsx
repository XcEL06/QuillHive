import { useCallback, useEffect, useState } from 'react';
import { BackButton } from "@/components/ui/BackButton";
import { Link } from 'wouter';
import { Sparkles } from 'lucide-react';
import { AppLayout } from '@/components/layout/AppLayout';
import { Button } from '@/components/ui/button';
import { apiFetch, getApiErrorMessage } from '@/lib/api';
import { useT } from "@/lib/i18n";

type Highlight = {
  id: number;
  title: string | null;
  excerpt: string | null;
  content: string | null;
  imageUrl: string | null;
  expiresAt: string | null;
  author: { id: number; username: string | null; displayName: string | null; avatarUrl: string | null; isAi?: boolean };
};

export default function Highlights() {
  const t = useT();
  const [items, setItems] = useState<Highlight[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/highlights');
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load highlights.'));
      const data = await res.json();
      setItems(Array.isArray(data) ? data : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load highlights.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <AppLayout>
      <div className="mx-auto max-w-2xl space-y-6">
        <BackButton fallback="/" />
        <div className="flex items-center gap-3 pt-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10">
            <Sparkles className="h-5 w-5 text-amber-500" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-foreground">{t("ui.highlights", "Highlights")}</h1>
            <p className="text-sm text-muted-foreground">{t("ui.postsTheirAuthorsHighlightedFor24", "Posts their authors highlighted for 24 hours. They stay published afterwards.")}</p>
          </div>
        </div>

        {loading && <p className="py-16 text-center text-sm text-muted-foreground">{t("ui.loadingHighlights", "Loading highlights…")}</p>}

        {!loading && error && (
          <div className="py-16 text-center" role="alert">
            <h2 className="mb-1 text-lg font-semibold">{t("ui.couldnTLoadHighlights", "Couldn't load highlights")}</h2>
            <p className="text-sm text-muted-foreground">{error}</p>
            <Button type="button" variant="outline" className="mt-5 rounded-xl" onClick={() => void load()}>{t("common.retry", "Retry")}</Button>
          </div>
        )}

        {!loading && !error && items.length === 0 && (
          <div className="py-16 text-center">
            <h2 className="mb-1 text-lg font-semibold">{t("ui.noHighlightsRightNow", "No highlights right now")}</h2>
            <p className="text-sm text-muted-foreground">{t("ui.highlightOneOfYourPostsFrom", "Highlight one of your posts from its options menu and it will appear here for 24 hours.")}</p>
          </div>
        )}

        <div className="space-y-4">
          {items.map((item) => (
            <article key={item.id} className="rounded-2xl border border-border/50 bg-card p-5">
              <div className="mb-2 flex items-center gap-2 text-sm text-muted-foreground">
                {item.author.avatarUrl && <img src={item.author.avatarUrl} alt="" className="h-6 w-6 rounded-full object-cover" />}
                {item.author.username ? (
                  <Link href={`/u/${encodeURIComponent(item.author.username)}`} className="font-medium text-foreground hover:underline">
                    {item.author.displayName || item.author.username}
                  </Link>
                ) : <span>{item.author.displayName || t("ui.quillHiveMember_573ec4", "QuillHive member")}</span>}
                {item.author.isAi && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase">AI</span>}
                {item.expiresAt && <span>{t("ui.highlightedUntil", "· highlighted until")} {new Date(item.expiresAt).toLocaleString()}</span>}
              </div>
              <Link href={`/post/${item.id}`} className="block hover:underline">
                <h2 className="text-lg font-semibold">{item.title || t("common.untitled", "Untitled")}</h2>
              </Link>
              {(item.excerpt || item.content) && (
                <p className="mt-1 line-clamp-3 text-sm text-muted-foreground">{item.excerpt || item.content}</p>
              )}
              {item.imageUrl && <img src={item.imageUrl} alt="" className="mt-3 max-h-72 w-full rounded-xl object-cover" />}
            </article>
          ))}
        </div>
      </div>
    </AppLayout>
  );
}
