import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { Star, ArrowRight } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useT } from "@/lib/i18n";

type FeaturedSlot = {
  id: number;
  slotKey: string;
  targetType: string;
  targetId: number;
  title: string | null;
  description: string | null;
  imageUrl: string | null;
  linkUrl: string | null;
};

function targetHref(slot: FeaturedSlot): string {
  if (slot.linkUrl && !/^https?:/i.test(slot.linkUrl)) return slot.linkUrl;
  switch (slot.targetType) {
    case 'post': return `/post/${slot.targetId}`;
    case 'job': return '/workspace?tab=work';
    case 'group': return `/groups/${slot.targetId}`;
    default: return '/explore';
  }
}

/** Home consumer for admin featured slots (restored from original).
 *  Renders nothing when no active slot exists — no empty box, no burn
 *  beyond one cached-able GET. */
export function FeaturedHero({ slotKey = 'home_hero' }: { slotKey?: string }) {
  const t = useT();
  const [slot, setSlot] = useState<FeaturedSlot | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/featured')
      .then((r) => (r.ok ? r.json() : { slots: [] }))
      .then((d) => {
        if (cancelled) return;
        const slots: FeaturedSlot[] = Array.isArray(d.slots) ? d.slots : [];
        setSlot(slots.find((s) => s.slotKey === slotKey) ?? null);
      })
      .catch(() => { if (!cancelled) setSlot(null); });
    return () => { cancelled = true; };
  }, [slotKey]);

  if (!slot) return null;
  const title = slot.title || 'Featured';
  const inner = (
    <div className="group flex items-stretch overflow-hidden rounded-xl border border-amber-500/25 bg-amber-500/5 transition-colors hover:border-amber-500/50">
      {slot.imageUrl && (
        <div className="hidden w-28 shrink-0 overflow-hidden bg-muted sm:block">
          <img src={slot.imageUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col justify-center p-4">
        <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
          <Star className="h-3 w-3 fill-current" aria-hidden="true" /> {t("levels.featured", "Featured")}
        </div>
        <h3 className="line-clamp-1 font-serif text-base font-bold leading-tight text-foreground md:text-lg">{title}</h3>
        {slot.description && <p className="line-clamp-2 text-xs text-muted-foreground">{slot.description}</p>}
      </div>
      <div className="self-center pr-4 text-amber-600 dark:text-amber-300">
        <ArrowRight className="h-4 w-4" aria-hidden="true" />
      </div>
    </div>
  );

  if (slot.linkUrl && /^https?:/i.test(slot.linkUrl)) {
    return (
      <a href={slot.linkUrl} target="_blank" rel="noopener noreferrer" className="mb-3 block" data-testid="featured-hero-link">
        {inner}
      </a>
    );
  }
  return (
    <Link href={targetHref(slot)} className="mb-3 block" data-testid="featured-hero-link">
      {inner}
    </Link>
  );
}
