import { ArrowLeft } from "lucide-react";
import { useLocation } from "wouter";
import { useT } from "@/lib/i18n";

export function BackButton({ fallback = "/" }: { fallback?: string }) {
  const t = useT();
  const [, navigate] = useLocation();
  const goBack = () => {
    // Only use history when the previous entry is same-origin; otherwise
    // (deep link, external referrer, fresh tab) go to the in-app fallback
    // instead of navigating the user off-site.
    let sameOriginReferrer = false;
    try {
      sameOriginReferrer = !!document.referrer && new URL(document.referrer).origin === window.location.origin;
    } catch {
      sameOriginReferrer = false;
    }
    if (sameOriginReferrer && window.history.length > 1) {
      window.history.back();
    } else {
      navigate(fallback.startsWith("/") ? fallback : "/");
    }
  };
  return (
    <button
      type="button"
      onClick={goBack}
      className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" /> {t("common.back", "Back")}
    </button>
  );
}
