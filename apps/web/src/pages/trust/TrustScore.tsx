import { ShieldCheck } from "lucide-react";
import { Link } from "wouter";
import { TrustProfilePanel } from "@/components/trust/TrustProfilePanel";
import { trustLevelLabel } from "@/components/trust/TrustBadge";
import { useT } from "@/lib/i18n";
import { AppLayout } from "@/components/layout/AppLayout";
import { BackButton } from "@/components/ui/BackButton";

/**
 * Your Trust Score page (/trust): full breakdown, progress to the next
 * level, and a plain explanation of how the score is calculated.
 * Visibility controls live in Settings → Privacy as their primary home
 * (Emmanuel), this page links there instead of duplicating the
 * controls. The profile shows only the badge and a link here.
 *
 * Pillar weights mirror TRUST_CONFIG in
 * apps/api/src/features/trust/trustRedesign.ts (see TRUST_SCORE.md):
 * outcomes 35, consistency 20, content 20, community 15, identity 10.
 * The explanation stays plain: weights, gates, decay and anti-farm
 * rules, without a step-by-step recipe for gaming the score.
 */
const PILLARS = [
  { key: "outcomes", labelKey: "trust.componentOutcomes", label: "Verified outcomes", points: 35, descKey: "trust.howOutcomesDesc", desc: "Completed Workspace jobs and commissions with real people. Creators can earn most of these points instead through quality interactions from real people, so nobody has to take jobs to build trust." },
  { key: "consistency", labelKey: "trust.componentConsistency", label: "Consistency", points: 20, descKey: "trust.howConsistencyDesc", desc: "Showing up steadily over the last 90 days: active weeks, a run of active weeks, and active days. Steady weeks count for more than one busy burst, and spam or duplicate behaviour reduces it." },
  { key: "content", labelKey: "trust.componentContentQuality", label: "Content quality", points: 20, descKey: "trust.howContentDesc", desc: "Whether real people save your work and discuss it in depth. A little evidence counts for only a little; this part grows as more real people respond." },
  { key: "community", labelKey: "trust.componentCommunity", label: "Community trust", points: 15, descKey: "trust.howCommunityDesc", desc: "Appreciations, the range of different people who engage with you, skill endorsements, responsibility in groups, and keeping a clean record." },
  { key: "identity", labelKey: "trust.componentIdentity", label: "Identity", points: 10, descKey: "trust.howIdentityDesc", desc: "The basics that show a real, settled account: a verified email, a complete profile, account age, two-factor authentication, and finishing onboarding." },
] as const;

const LEVEL_GATES = [
  { level: "new_voice", gateKey: "trust.howGateNewVoice", gate: "Starting level, below 30 points." },
  { level: "rising", gateKey: "trust.howGateRising", gate: "30 or more points and 2 active weeks." },
  { level: "established", gateKey: "trust.howGateEstablished", gate: "55 or more points, 8 active weeks, and 1 verified outcome or 25 quality interactions." },
  { level: "featured", gateKey: "trust.howGateFeatured", gate: "70 or more points, 16 active weeks, and 3 verified outcomes or 100 quality interactions." },
  { level: "luminary", gateKey: "trust.howGateLuminary", gate: "85 or more points, 26 active weeks, 10 verified outcomes or 500 quality interactions, and a solid identity." },
] as const;

const HELPS = [
  { key: "trust.howHelps1", text: "Finish Workspace jobs or commissions, or earn deep comments, saves and appreciations from real people." },
  { key: "trust.howHelps2", text: "Post or comment steadily across weeks, not in one burst." },
  { key: "trust.howHelps3", text: "Verify your email, complete your profile, and turn on two-factor authentication." },
] as const;

const HURTS = [
  { key: "trust.howHurts1", text: "Spam, duplicate posts and moderation strikes lower your score. Strikes take effect straight away." },
  { key: "trust.howHurts2", text: "Long inactivity lets your score decay." },
  { key: "trust.howHurts3", text: "Trying to farm engagement earns nothing and can be treated as spam." },
] as const;

export default function TrustScore() {
  const t = useT();
  return (
    <AppLayout><div className="mx-auto w-full min-w-0 max-w-2xl py-6 text-start [overflow-wrap:anywhere]">
      <BackButton fallback="/profile" />
      <h1 className="flex items-center gap-2 text-xl font-semibold">
        <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
        {t("nav.trustScore", "Trust Score")}
      </h1>
      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
        {t(
          "settings.trustVisibilityDesc",
          "Your Trust Score is your track record on QuillHive. Choose who can see it and how it appears. You always see your full score, and hiding it never changes your score or reach.",
        )}
      </p>

      <div className="mt-6">
        <TrustProfilePanel />
      </div>

      <section
        aria-label={t("trust.howTitle", "How your Trust Score is calculated")}
        className="mt-4 min-w-0 space-y-4 rounded-2xl border border-border/60 bg-card p-4 sm:p-5"
        data-testid="trust-how-calculated"
      >
        <div>
          <h2 className="text-sm font-semibold">
            {t("trust.howTitle", "How your Trust Score is calculated")}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
            {t("trust.howIntro", "Your score is out of 100 and is the sum of five parts. It is earned from real activity over time, so a new account starts near zero.")}
          </p>
        </div>

        <ul className="space-y-3">
          {PILLARS.map((pillar) => (
            <li key={pillar.key} className="min-w-0 rounded-xl bg-muted/30 p-3">
              <p className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm font-semibold">{t(pillar.labelKey, pillar.label)}</span>
                <span className="text-xs font-medium tabular-nums text-muted-foreground">
                  {t("trust.pointsOf", "{{points}} of {{max}} points", { points: pillar.points, max: 100 })}
                </span>
              </p>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{t(pillar.descKey, pillar.desc)}</p>
            </li>
          ))}
        </ul>

        <div>
          <h3 className="text-sm font-semibold">
            {t("trust.howLevelsTitle", "Levels need more than points")}
          </h3>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
            {t("trust.howLevelsIntro", "Each level needs its score and proof over time. Points alone do not promote you.")}
          </p>
          <ul className="mt-2 space-y-1.5 text-sm text-muted-foreground">
            {LEVEL_GATES.map((row) => (
              <li key={row.level}>
                <span className="font-medium text-foreground">{trustLevelLabel(t, row.level)}</span>
                {" · "}
                {t(row.gateKey, row.gate)}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-sm text-muted-foreground">
            {t("trust.howActiveWeekNote", "An active week is a week when you post or comment. Quality interactions are deep comments, saves and appreciations from real people.")}
          </p>
        </div>

        <div>
          <h3 className="text-sm font-semibold">
            {t("trust.howDecayTitle", "Staying active matters")}
          </h3>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
            {t("trust.howDecayDesc", "After 30 days without posting or commenting, your score falls slowly, about 1 point a week, until you return. The fall has a floor, and posting or commenting stops it.")}
          </p>
        </div>

        <div>
          <h3 className="text-sm font-semibold">
            {t("trust.howAntiFarmTitle", "What does not count")}
          </h3>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
            {t("trust.howAntiFarmDesc", "Your own engagement and engagement from AI accounts earn no credit. Repeated actions from the same person count only up to a small cap, and one post or interaction cannot look like a track record. Your score can also rise only a little each day and each week, however much happens at once.")}
          </p>
        </div>

        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div>
            <h3 className="text-sm font-semibold">{t("trust.howHelpsTitle", "What helps")}</h3>
            <ul className="mt-1 list-disc space-y-1 ps-5 text-sm text-muted-foreground">
              {HELPS.map((item) => (
                <li key={item.key}>{t(item.key, item.text)}</li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="text-sm font-semibold">{t("trust.howHurtsTitle", "What hurts")}</h3>
            <ul className="mt-1 list-disc space-y-1 ps-5 text-sm text-muted-foreground">
              {HURTS.map((item) => (
                <li key={item.key}>{t(item.key, item.text)}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section
        aria-label={t("settings.trustVisibilityTitle", "Trust Score visibility")}
        className="mt-4 min-w-0 space-y-3 rounded-2xl border border-border/60 bg-card p-4 sm:p-5"
      >
        <h2 className="text-sm font-semibold">
          {t("settings.trustVisibilityTitle", "Trust Score visibility")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("ui.whoCanSeeYourTrustScore", "Who can see your Trust Score, everyone, followers, mutuals or only you, is controlled in Settings, under Privacy.")}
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
