import { ArrowLeft } from "lucide-react";
import { useLocation } from "wouter";
import { useT } from "@/lib/i18n";
import { hasInAppHistory } from "@/lib/navigationHistory";

/**
 * The one back arrow for every necessary page (Emmanuel 2027-01-02).
 * Top-left, compact, same style everywhere. Returns to the previous
 * in-app page the user was on (same as phone/browser back). Only a
 * deep link / fresh tab with no in-app history uses the fallback,
 * which should be the sensible parent page, never Home by default
 * when the user actually came from somewhere.
 *
 * `onClick` is for in-page detail views (a room, a conversation, a
 * settings section) whose "previous page" is internal state, not a
 * route. It keeps the same single arrow instead of an ad-hoc one.
 */
export function BackButton({
  fallback = "/",
  label,
  iconOnly = false,
  onClick,
  className = "",
}: {
  fallback?: string;
  label?: string;
  iconOnly?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  const t = useT();
  const [, navigate] = useLocation();
  const text = label ?? t("common.back", "Back");
  const goBack = () => {
    if (onClick) {
      onClick();
      return;
    }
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
      aria-label={text}
      title={text}
      className={`mb-3 inline-flex min-h-11 items-center gap-1.5 rounded-lg text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${iconOnly ? "min-w-11 justify-center px-2" : "pe-2"} ${className}`}
    >
      <ArrowLeft className="h-4 w-4 shrink-0 rtl:-scale-x-100" aria-hidden="true" />
      {!iconOnly && text}
    </button>
  );
}
