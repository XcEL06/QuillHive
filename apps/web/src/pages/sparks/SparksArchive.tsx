import { useCallback, useEffect, useState } from 'react';
import { BackButton } from "@/components/ui/BackButton";
import { AppLayout } from '@/components/layout/AppLayout';
import { Button } from '@/components/ui/button';
import { apiFetch, getApiErrorMessage } from '@/lib/api';
import { useT } from "@/lib/i18n";

type ExpiredSpark = {
  id: number;
  content: string | null;
  imageUrl: string | null;
  createdAt: string;
  expiresAt: string | null;
};

export default function SparksArchive() {
  const t = useT();
  const [sparks, setSparks] = useState<ExpiredSpark[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (nextPage = 1) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/sparks/mine/expired?page=${nextPage}&limit=24`);
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load your expired Sparks.'));
      const data = await res.json() as { sparks?: ExpiredSpark[]; hasMore?: boolean };
      const rows = Array.isArray(data.sparks) ? data.sparks : [];
      setSparks((prev) => nextPage === 1 ? rows : [...prev, ...rows.filter((r) => !prev.some((p) => p.id === r.id))]);
      setPage(nextPage);
      setHasMore(Boolean(data.hasMore));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your expired Sparks.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <AppLayout>
      <div className="mx-auto max-w-2xl space-y-6 py-4">
        <BackButton fallback="/profile" />
        <div>
          <h1 className="text-2xl font-bold">{t("ui.yourExpiredSparks", "Your expired Sparks")}</h1>
          <p className="text-sm text-muted-foreground">{t("ui.onlyYouCanSeeTheseExpired", "Only you can see these. Expired Sparks are no longer shown to anyone else.")}</p>
        </div>
        {loading && sparks.length === 0 && <p className="py-16 text-center text-sm text-muted-foreground">{t("settings.loading", "Loading…")}</p>}
        {!loading && error && sparks.length === 0 && (
          <div className="py-16 text-center" role="alert">
            <h2 className="mb-1 text-lg font-semibold">{t("ui.couldnTLoadYourArchive", "Couldn't load your archive")}</h2>
            <p className="text-sm text-muted-foreground">{error}</p>
            <Button type="button" variant="outline" className="mt-5 rounded-xl" onClick={() => void load()}>{t("common.retry", "Retry")}</Button>
          </div>
        )}
        {!loading && !error && sparks.length === 0 && (
          <p className="py-16 text-center text-sm text-muted-foreground">{t("ui.noExpiredSparksYetWhenA", "No expired Sparks yet. When a Spark's 24 hours end, it will be kept here for you.")}</p>
        )}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          {sparks.map((spark) => (
            <article key={spark.id} className="overflow-hidden rounded-2xl border border-border/50 bg-card">
              {spark.imageUrl && <img src={spark.imageUrl} alt="" className="aspect-square w-full object-cover" loading="lazy" />}
              <div className="p-3">
                <p className="line-clamp-4 text-sm">{spark.content || t("spark.post", "Spark")}</p>
                <p className="mt-2 text-xs text-muted-foreground">
                  {new Date(spark.createdAt).toLocaleDateString()}
                  {spark.expiresAt ? t("ui.expired_9908bf", "· expired {{v1}}", { v1: new Date(spark.expiresAt).toLocaleDateString() }) : ''}
                </p>
              </div>
            </article>
          ))}
        </div>
        {hasMore && (
          <div className="text-center">
            <Button variant="outline" className="rounded-xl" disabled={loading} onClick={() => void load(page + 1)}>
              {loading ? t("settings.loading", "Loading…") : t("common.loadMore", "Load more")}
            </Button>
            {error && <p className="mt-2 text-xs text-destructive" role="alert">{error}</p>}
          </div>
        )}
      </div>
    </AppLayout>
  );
}
