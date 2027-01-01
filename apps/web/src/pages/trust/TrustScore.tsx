import { ShieldCheck } from "lucide-react";
import { Link } from "wouter";
import { TrustProfilePanel } from "@/components/trust/TrustProfilePanel";
import { useT } from "@/lib/i18n";
import { AppLayout } from "@/components/layout/AppLayout";
import { BackButton } from "@/components/ui/BackButton";

/**
 * Your Trust Score page (/trust): full breakdown and progress to the
 * next level. Visibility controls live in Settings → Privacy as their
 * primary home (Emmanuel) — this page links there instead of
 * duplicating the controls.
 */
export default function TrustScore() {
  const t = useT();
  return (
    <AppLayout><div className="mx-auto w-full max-w-2xl px-4 py-6">
      <BackButton fallback="/profile" />
      <h1 className="flex items-center gap-2 text-xl font-semibold">
        <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
        {t("nav.trustScore", "Trust Score")}
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {t(
          "settings.trustVisibilityDesc",
          "Your Trust Score is your track record on QuillHive. Choose who can see it and how it appears. You always see your full score, and hiding it never changes your score or reach.",
        )}
      </p>

      <div className="mt-6">
        <TrustProfilePanel />
      </div>

      <section
        aria-label={t("settings.trustVisibilityTitle", "Trust Score visibility")}
        className="mt-4 space-y-3 rounded-2xl border border-border/60 bg-card p-5"
      >
        <h2 className="text-sm font-semibold">
          {t("settings.trustVisibilityTitle", "Trust Score visibility")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("ui.whoCanSeeYourTrustScore", "Who can see your Trust Score — everyone, followers, mutuals or only you — is controlled in Settings, under Privacy.")}
        </p>
        <Link
          href="/settings#privacy"
          className="inline-flex min-h-11 items-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground"
        >
          {t("ui.openPrivacySettings", "Open Privacy settings")}
        </Link>
      </section>
    </div></AppLayout>
  );
}
