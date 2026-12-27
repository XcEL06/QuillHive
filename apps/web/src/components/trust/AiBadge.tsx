import { Bot } from "lucide-react";
import { useT } from "@/lib/i18n";

/**
 * AI-account disclosure. This is intentionally independent of the Trust
 * Score badge: an AI account must stay labelled even when its owner hid
 * their score/level, when the level is New Voice (hidden on compact
 * surfaces), or when the payload carries no trust badge at all.
 * Tolerates every payload shape the API may send (`isAi` on the user,
 * `author.isAi`, `authorIsAi`, `trustBadge.isAi`, …) and renders nothing
 * when the field is absent.
 */
export function resolveIsAi(...candidates: unknown[]): boolean {
  for (const candidate of candidates) {
    if (candidate === true) return true;
    if (!candidate || typeof candidate !== "object") continue;
    const record = candidate as Record<string, unknown>;
    if (record.isAi === true || record.authorIsAi === true) return true;
    for (const key of ["author", "user", "creator", "trustBadge", "authorTrustBadge"]) {
      const nested = record[key];
      if (nested && typeof nested === "object" && (nested as Record<string, unknown>).isAi === true) {
        return true;
      }
    }
  }
  return false;
}

export function AiBadge({
  isAi,
  className = "",
}: {
  isAi?: boolean | null;
  className?: string;
}) {
  const t = useT();
  if (!isAi) return null;
  const label = t("trust.aiAccount", "AI account");
  return (
    <span
      data-testid="ai-badge"
      title={label}
      aria-label={label}
      className={`inline-flex shrink-0 items-center gap-0.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-px text-[10px] font-bold leading-tight text-cyan-700 dark:text-cyan-300 ${className}`}
    >
      <Bot className="h-3 w-3" aria-hidden="true" />
      AI
    </span>
  );
}
