import { ArrowLeft } from "lucide-react";
import { useLocation } from "wouter";
import { useT } from "@/lib/i18n";
import { hasInAppHistory } from "@/lib/navigationHistory";

/**
 * Back returns to the previous in-app page (same as phone/browser back).
 * Only a deep link / fresh tab with no in-app history uses the fallback —
 * never Home by default when the user actually came from somewhere.
 */
export function BackButton({ fallback = "/" }: { fallback?: string }) {
  const t = useT();
  const [, navigate] = useLocation();
  const goBack = () => {
    const current = `${window.location.pathname}${window.location.search}`;
    if (hasInAppHistory(current) && window.history.length > 1) {
      window.history.back();
    } else {
      navigate(fallback.startsWith("/") ? fallback : "/");
    }
  };
  return (
    <button
      type="button"
      onClick={goBack}
      className="mb-3 inline-flex min-h-11 items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" /> {t("common.back", "Back")}
    </button>
  );
}
