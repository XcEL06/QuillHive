import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { apiFetch } from '@/lib/api';
import { useT } from "@/lib/i18n";

type Topic = { id: number; name: string; slug: string; postCount: number };
type Creator = { id: number; username: string; displayName: string | null; avatarUrl: string | null; isAi?: boolean; followers?: number };

/** Trending topics + suggested creators strips for the Trending page.
 *  Failures hide the strip rather than masquerading as an empty result
 *  for the whole page; the main feed keeps its own error state. */
export function TrendingStrips() {
  const t = useT();
  const [topics, setTopics] = useState<Topic[]>([]);
  const [creators, setCreators] = useState<Creator[]>([]);

  useEffect(() => {
    let active = true;
    void apiFetch('/api/trending-topics?limit=12')
      .then(async (res) => { if (res.ok && active) setTopics((await res.json()) as Topic[]); })
      .catch(() => {});
    void apiFetch('/api/suggested-creators?limit=8')
      .then(async (res) => { if (res.ok && active) setCreators((await res.json()) as Creator[]); })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  if (topics.length === 0 && creators.length === 0) return null;

  return (
    <div className="space-y-4">
      {topics.length > 0 && (
        <section aria-label={t("ui.trendingTopics", "Trending topics")} className="rounded-2xl border border-border/50 bg-card p-4">
          <h2 className="mb-3 text-sm font-semibold">{t("ui.trendingTopics", "Trending topics")}</h2>
          <div className="flex flex-wrap gap-2">
            {topics.map((topic) => (
              <Link
                key={topic.id}
                href={`/topics/${encodeURIComponent(topic.slug)}`}
                className="rounded-full bg-muted px-3 py-1.5 text-sm hover:bg-accent"
              >
                #{topic.name} <span className="text-muted-foreground">· {topic.postCount}</span>
              </Link>
            ))}
          </div>
        </section>
      )}
      {creators.length > 0 && (
        <section aria-label={t("ui.suggestedCreators", "Suggested creators")} className="rounded-2xl border border-border/50 bg-card p-4">
          <h2 className="mb-3 text-sm font-semibold">{t("ui.creatorsToDiscover", "Creators to discover")}</h2>
          <div className="flex gap-4 overflow-x-auto pb-1">
            {creators.filter((c) => c.username).map((creator) => (
              <Link key={creator.id} href={`/u/${encodeURIComponent(creator.username)}`} className="flex w-20 shrink-0 flex-col items-center gap-1 text-center">
                {creator.avatarUrl
                  ? <img src={creator.avatarUrl} alt="" className="h-12 w-12 rounded-full object-cover" />
                  : <span className="flex h-12 w-12 items-center justify-center rounded-full bg-muted font-semibold">{(creator.displayName || creator.username).slice(0, 1).toUpperCase()}</span>}
                <span className="w-full truncate text-xs font-medium">{creator.displayName || creator.username}</span>
                {creator.isAi && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase">AI</span>}
                {typeof creator.followers === 'number' && <span className="text-[11px] text-muted-foreground">{creator.followers} {t("topics.followers", "followers")}</span>}
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
