import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useT, useI18n } from "@/lib/i18n";

export type TrustTier = 'high' | 'medium' | 'low';

const TIER_STYLES: Record<TrustTier, { dot: string; label: string }> = {
  high: { dot: 'bg-emerald-500', get label() { return useI18n.getState().t("ui.strongEngagementSignal", "Strong engagement signal"); } },
  medium: { dot: 'bg-yellow-500', get label() { return useI18n.getState().t("ui.typicalEngagementSignal", "Typical engagement signal"); } },
  low: { dot: 'bg-rose-500', get label() { return useI18n.getState().t("ui.limitedEngagementSignal", "Limited engagement signal"); } },
};

export function TrustIndicator({ tier }: { tier?: TrustTier | null }) {
  const t = useT();
  if (!tier) return null;
  const s = TIER_STYLES[tier];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          aria-label={s.label}
          className="inline-flex items-center"
          data-testid={`trust-indicator-${tier}`}
        >
          <span className={`w-2 h-2 rounded-full ${s.dot}`} />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-xs">
        {t("ui.communityEngagementIndicator", "Community engagement indicator:")} {s.label}{t("ui.thisIsNotAnOriginalityOr", ". This is not an originality or authorship finding.")}
      </TooltipContent>
    </Tooltip>
  );
}
