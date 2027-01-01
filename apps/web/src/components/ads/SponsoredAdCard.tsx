import { useEffect, useRef } from "react";
import { Link } from "wouter";
import { ExternalLink, Megaphone } from "lucide-react";
import { apiRequest, mediaUrl } from "@/lib/api";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";

export interface SponsoredAd {
  id: number;
  headline: string;
  body: string;
  mediaUrl?: string | null;
  destinationUrl: string;
  callToAction: string;
  advertiser: {
    id: number;
    username: string;
    displayName: string;
    avatarUrl?: string | null;
  };
  sponsored: true;
}

/**
 * Native-looking feed card for a paid Create Ad campaign. Styled like a
 * normal post, but always clearly labeled "Sponsored". Distinct from the
 * AdSense AdSlot and from Boosted posts.
 */
export function SponsoredAdCard({ ad }: { ad: SponsoredAd }) {
  const t = useT();
  const cardRef = useRef<HTMLElement | null>(null);
  const impressionSentRef = useRef(false);

  useEffect(() => {
    const element = cardRef.current;
    if (!element || impressionSentRef.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && !impressionSentRef.current) {
          impressionSentRef.current = true;
          void apiRequest("POST", `/api/ads/${ad.id}/impression`).catch(() => {});
          observer.disconnect();
        }
      },
      { threshold: 0.5 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ad.id]);

  const handleClick = () => {
    void apiRequest("POST", `/api/ads/${ad.id}/click`).catch(() => {});
  };

  return (
    <article
      ref={cardRef}
      className="rounded-xl border border-border/70 bg-card p-4 shadow-sm"
      aria-label={t("ui.sponsoredPostBy", "Sponsored post by {{v1}}", { v1: ad.advertiser.displayName })}
      data-testid={`sponsored-ad-${ad.id}`}
    >
      <header className="flex items-center gap-3">
        <Link href={`/u/${encodeURIComponent(ad.advertiser.username)}`} className="shrink-0">
          <Avatar className="h-10 w-10">
            <AvatarImage src={ad.advertiser.avatarUrl || undefined} alt={ad.advertiser.displayName} />
            <AvatarFallback>{ad.advertiser.displayName.slice(0, 2).toUpperCase()}</AvatarFallback>
          </Avatar>
        </Link>
        <div className="min-w-0 flex-1">
          <Link
            href={`/u/${encodeURIComponent(ad.advertiser.username)}`}
            className="block truncate text-sm font-semibold hover:text-primary hover:underline"
          >
            {ad.advertiser.displayName}
          </Link>
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Megaphone className="h-3 w-3" aria-hidden />
            {t("ui.sponsoredAd", "Sponsored · Ad")}
          </span>
        </div>
        <Badge variant="secondary" className="shrink-0">{t("ui.sponsored", "Sponsored")}</Badge>
      </header>

      <h3 className="mt-3 text-base font-semibold leading-snug">{ad.headline}</h3>
      <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground/90">{ad.body}</p>

      {ad.mediaUrl && (
        <img
          src={mediaUrl(ad.mediaUrl)}
          alt={ad.headline || t("ui.sponsoredImage", "Sponsored image")}
          className="mt-3 max-h-80 w-full rounded-lg object-cover"
          loading="lazy"
        />
      )}

      <div className="mt-3 flex justify-end">
        <Button asChild size="sm" className="gap-1.5 rounded-full">
          <a href={ad.destinationUrl} target="_blank" rel="noopener noreferrer sponsored" onClick={handleClick}>
            {ad.callToAction}
            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          </a>
        </Button>
      </div>
    </article>
  );
}
