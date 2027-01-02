import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { AlertTriangle } from "lucide-react";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { adminLabel } from "./adminLabels";
import { useT, useI18n } from "@/lib/i18n";

const FLAG_METADATA: Record<string, { label: string; description: string; category: "Core" | "Future" }> = {
  registration_open: { get label() { return useI18n.getState().t("ui.registrationOpen", "Registration Open"); }, get description() { return useI18n.getState().t("ui.allowNewAccountsToRegisterEmail", "Allow new accounts to register (email and social sign-up). On by default; existing users can still sign in when off."); }, category: "Core" },
  maintenance_mode: { get label() { return useI18n.getState().t("ui.maintenanceMode", "Maintenance Mode"); }, get description() { return useI18n.getState().t("ui.blockNonAdminUseAndAPI", "Block non-admin use and API writes while you work on the platform. Admins can still sign in and operate. Off by default."); }, category: "Core" },
  post_creation_enabled: { get label() { return useI18n.getState().t("ui.postCreation", "Post Creation"); }, get description() { return useI18n.getState().t("ui.allowCreatingPostsSparksPollsAnd", "Allow creating posts, Sparks, polls and Motion uploads. On by default."); }, category: "Core" },
  quick_posts_enabled: { get label() { return useI18n.getState().t("ui.sparksQuickPosts", "Sparks (Quick Posts)"); }, get description() { return useI18n.getState().t("ui.allowCreatingSparksOnByDefault", "Allow creating Sparks. On by default; existing Sparks stay readable when off."); }, category: "Core" },
  ai_tools_enabled: { get label() { return useI18n.getState().t("ui.aITools", "AI Tools"); }, get description() { return useI18n.getState().t("ui.allowAIWritingAssistanceForAdministrators", "Allow AI writing assistance for administrators. Off by default; requires AI provider configuration."); }, category: "Future" },
  polls_enabled: { get label() { return useI18n.getState().t("groups.polls", "Polls"); }, get description() { return useI18n.getState().t("ui.allowCreatingAndVotingInPolls", "Allow creating and voting in polls. On by default."); }, category: "Core" },
  motion_enabled: { get label() { return useI18n.getState().t("ui.motionVideo", "Motion (Video)"); }, get description() { return useI18n.getState().t("ui.allowTheMotionVideoFeedAnd", "Allow the Motion video feed and video uploads. Off by default."); }, category: "Future" },
  chains_enabled: { get label() { return useI18n.getState().t("nav.chains", "Chains"); }, get description() { return useI18n.getState().t("ui.allowCollaborativeChainsOffByDefault", "Allow collaborative Chains. Off by default."); }, category: "Future" },
  series_enabled: { get label() { return useI18n.getState().t("nav.series", "Series"); }, get description() { return useI18n.getState().t("ui.allowSeriesPagesAndAddingPosts", "Allow Series pages and adding posts to a series. Off by default."); }, category: "Future" },
  highlights_enabled: { get label() { return useI18n.getState().t("ui.highlights", "Highlights"); }, get description() { return useI18n.getState().t("ui.allowPublishingAndViewingHighlightsVia", "Allow publishing and viewing Highlights via the API. Off by default."); }, category: "Future" },
  gallery_enabled: { get label() { return useI18n.getState().t("nav.gallery", "Gallery"); }, get description() { return useI18n.getState().t("ui.showTheGalleryPageAndAPI", "Show the Gallery page and API. Off by default; turning it off hides Gallery entirely."); }, category: "Core" },
  embed_enabled: { get label() { return useI18n.getState().t("ui.postEmbedsLinkPreviews", "Post Embeds & Link Previews"); }, get description() { return useI18n.getState().t("ui.allowEmbedCodesForPostsAnd", "Allow embed codes for posts and link previews in the editor. Off by default."); }, category: "Future" },
  creator_income_enabled: {
    get label() { return useI18n.getState().t("ui.creatorEarningsIncomeMonetization", "Creator Earnings (Income & Monetization)"); },
    get description() { return useI18n.getState().t("ui.masterSwitchForALLUserEarnings", "Master switch for ALL user earnings: income tracking, paid service listings and commissions, service checkout, hourly rates, earnings balances and withdrawal requests. Off by default, users cannot earn while off. Skills, availability and endorsements are not earnings and keep working either way. Boost and Create Ad payments are platform revenue and keep working either way. Existing earnings data is preserved and stays admin-readable while off."); },
    category: "Core",
  },
  magic_link_enabled: { get label() { return useI18n.getState().t("ui.magicLinkSignIn", "Magic Link Sign-In"); }, get description() { return useI18n.getState().t("ui.allowPasswordlessEmailSignInLinks", "Allow passwordless email sign-in links. Off by default."); }, category: "Core" },
  google_oauth_enabled: { get label() { return useI18n.getState().t("ui.googleSignIn", "Google Sign-In"); }, get description() { return useI18n.getState().t("ui.allowUsersToSignInOr", "Allow users to sign in or create an account with Google. Requires Google OAuth credentials. Off by default; QuillHive team only."); }, category: "Core" },
  github_oauth_enabled: { get label() { return useI18n.getState().t("ui.gitHubSignIn", "GitHub Sign-In"); }, get description() { return useI18n.getState().t("ui.allowUsersToSignInOr_9b5fc2", "Allow users to sign in or create an account with GitHub. Requires GitHub OAuth credentials. Off by default; QuillHive team only."); }, category: "Core" },
  passkey_enabled: { get label() { return useI18n.getState().t("settings.passkeys", "Passkeys"); }, get description() { return useI18n.getState().t("ui.allowPasskeyRegistrationAndSignIn", "Allow passkey registration and sign-in. Off by default; requires passkey RP configuration."); }, category: "Core" },
  referral_rewards_enabled: {
    get label() { return useI18n.getState().t("settings.referralRewards", "Referral Rewards"); },
    get description() { return useI18n.getState().t("ui.awardTrustScoreBonusesForValid", "Award trust score bonuses for valid referrals. Off by default - enable when ready."); },
    category: "Future",
  },
  referral_program_enabled: {
    get label() { return useI18n.getState().t("ui.userReferralProgram", "User Referral Program"); },
    get description() { return useI18n.getState().t("ui.allowEachUserToShareOne", "Allow each user to share one reusable referral link and view the people they referred. Off by default; QuillHive team only."); },
    category: "Future",
  },
  quillhive_coins_enabled: {
    get label() { return useI18n.getState().t("ui.quillHiveCoins", "QuillHive Coins"); },
    get description() { return useI18n.getState().t("ui.showAutomaticallyCalculatedUserCoinBalances", "Show automatically calculated user Coin balances based on trust, referrals, and original posts/comments. Coins are not cash. Off by default; QuillHive team only."); },
    category: "Future",
  },
  identity_verification_enabled: {
    get label() { return useI18n.getState().t("ui.identityVerification", "Identity Verification"); },
    get description() { return useI18n.getState().t("ui.exposeIdentityVerificationWhenASupported", "Expose identity verification when a supported provider is configured. Off by default."); },
    category: "Future",
  },
  phone_verification_enabled: {
    get label() { return useI18n.getState().t("ui.phoneVerification", "Phone Verification"); },
    get description() { return useI18n.getState().t("ui.exposePhoneVerificationOnlyWhenAn", "Expose phone verification only when an SMS provider is configured. Off by default."); },
    category: "Future",
  },
  ads_enabled: {
    get label() { return useI18n.getState().t("ui.advertisingCreateAdInFeedAds", "Advertising (Create Ad & In-Feed Ads)"); },
    get description() { return useI18n.getState().t("ui.allowPaidCreateAdCampaignsSponsored", "Allow paid Create Ad campaigns, sponsored feed delivery, and consented Google AdSense in-feed ads. Off by default; only the QuillHive team can change this setting. Existing campaigns stay manageable while off. This is platform revenue, separate from Creator Earnings."); },
    category: "Core",
  },
  boost_enabled: {
    get label() { return useI18n.getState().t("ui.boostPaidPostPromotion", "Boost (Paid Post Promotion)"); },
    get description() { return useI18n.getState().t("ui.allowNewPaidBoostCheckoutsAnd", "Allow new paid Boost checkouts and admin-granted boosts. On by default; only the QuillHive team can change this. Turning it off stops new purchases, already-paid boosts still fulfil, run, pause/resume and refund normally, so no paid time is stranded. Platform revenue, separate from Creator Earnings."); },
    category: "Core",
  },
  profile_cv_enabled: {
    get label() { return useI18n.getState().t("ui.profileCVDownloads", "Profile CV Downloads"); },
    get description() { return useI18n.getState().t("ui.allowUsersToDownloadAnATS", "Allow users to download an ATS-friendly CV generated from their profile. Off by default; QuillHive team only."); },
    category: "Future",
  },
  profile_cv_premium_only: {
    get label() { return useI18n.getState().t("ui.requirePremiumForProfileCVDownloads", "Require Premium for Profile CV Downloads"); },
    get description() { return useI18n.getState().t("ui.whenCVDownloadsAreEnabledRestrict", "When CV downloads are enabled, restrict them to premium members. Enable this when premium access is available; QuillHive team only."); },
    category: "Future",
  },
};

export default function AdminFeatureFlags({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const queryClient = useQueryClient();
  const [features, setFeatures] = useState<Record<string, boolean>>({});
  useEffect(() => { void fetchAdmin("/api/admin/settings/features").then(setFeatures).catch((err) => toast({ title: t("ui.couldNotLoadFeatureFlags", "Could not load feature flags"), description: err.message, variant: "destructive" })); }, [fetchAdmin, toast]);
  const canManageFlags = currentUser.role === "admin" || currentUser.role === "super_admin";
  const canManageOAuth = currentUser.role === "super_admin";
    const enabledCount = Object.values(features).filter(Boolean).length;
  const disabledCount = Object.keys(features).length - enabledCount;
  const requiresSuperAdmin = (key: string) => ["registration_open", "maintenance_mode", "creator_income_enabled", "magic_link_enabled", "google_oauth_enabled", "github_oauth_enabled", "passkey_enabled", "referral_program_enabled", "quillhive_coins_enabled", "identity_verification_enabled", "phone_verification_enabled", "ads_enabled", "boost_enabled", "profile_cv_enabled", "profile_cv_premium_only"].includes(key);
  const toggle = async (key: string, value: boolean) => { if (!canManageFlags || (requiresSuperAdmin(key) && !canManageOAuth) || !window.confirm(`${value ? "Enable" : "Disable"} ${FLAG_METADATA[key]?.label ?? "this feature"}?\n\n${FLAG_METADATA[key]?.description ?? "This applies platform-wide immediately."}`)) return; try { const updated = await fetchAdmin("/api/admin/settings/features", { method: "PATCH", body: JSON.stringify({ [key]: value }) }); setFeatures(updated); queryClient.setQueryData<Record<string, boolean>>(["feature-flags"], (current) => ({ ...current, [key]: value })); toast({ title: `${FLAG_METADATA[key]?.label ?? adminLabel(key)} ${value ? "enabled" : "disabled"}` }); } catch (err: any) { toast({ title: t("ui.couldNotUpdateFlag", "Could not update flag"), description: err.message, variant: "destructive" }); } };
  return <div className="space-y-4">
    <div>
      <h2 className="text-base font-semibold sm:text-lg">{t("ui.featureSwitches", "Feature switches")}</h2>
      <p className="text-xs text-muted-foreground">{t("ui.turnPlatformCapabilitiesOnOrOff", "Turn platform capabilities on or off. Every switch works in both states; changes apply immediately.")}</p>
    </div>
    <section className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
      <article className="rounded-xl border border-border/70 bg-background p-4 shadow-sm"><p className="text-xs text-muted-foreground">{t("ui.availableFlags", "Available flags")}</p><p className="mt-2 text-lg font-semibold sm:text-2xl">{Object.keys(features).length}</p></article>
      <article className="rounded-xl border border-border/70 bg-background p-4 shadow-sm"><p className="text-xs text-muted-foreground">{t("settings.enabled", "Enabled")}</p><p className="mt-2 text-lg font-semibold sm:text-2xl">{enabledCount}</p></article>
      <article className="rounded-xl border border-border/70 bg-background p-4 shadow-sm"><p className="text-xs text-muted-foreground">{t("settings.disabled", "Disabled")}</p><p className="mt-2 text-lg font-semibold sm:text-2xl">{disabledCount}</p></article>
      <article className="rounded-xl border border-border/70 bg-background p-4 shadow-sm"><p className="text-xs text-muted-foreground">{t("ui.masterSwitch", "Master switch")}</p><p className="mt-2 text-sm font-semibold">{features.creator_income_enabled ? t("ui.creatorIncomeEnabled", "Creator income enabled") : t("ui.creatorIncomeDisabled", "Creator income disabled")}</p></article>
    </section>
    <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm"><div className="flex items-center gap-2 border-b border-border/70 bg-muted/20 px-5 py-4"><AlertTriangle className="h-4 w-4 text-amber-500" /><p className="text-xs text-muted-foreground">{t("ui.changesApplyPlatformWideAndMay", "Changes apply platform-wide and may affect active users. Registration, maintenance, income, sign-in providers, advertising, boost, and profile CV switches are limited to the QuillHive team.")}</p></div><div className="divide-y divide-border/60">{Object.entries(features).map(([key, value]) => { const metadata = FLAG_METADATA[key]; const superAdminOnly = requiresSuperAdmin(key); return <div key={key} className="flex items-center justify-between gap-4 px-3 py-3 sm:px-5"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium">{metadata?.label ?? adminLabel(key)}</span><Badge variant={value ? "default" : "outline"} className="text-[10px]">{value ? t("settings.enabled", "Enabled") : t("ui.off", "Off")}</Badge></div><p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">{metadata?.description ?? t("ui.controlsAvailabilityOfThisPlatformCapability", "Controls availability of this platform capability.")}</p></div><Switch checked={value} disabled={!canManageFlags || (superAdminOnly && !canManageOAuth)} onCheckedChange={(v) => void toggle(key, v)} aria-label={`${metadata?.label ?? adminLabel(key)}: ${value ? t("settings.enabled", "Enabled") : t("ui.off", "Off")}`} title={metadata?.label ?? adminLabel(key)} /></div>; })}</div>{!canManageFlags && <p className="border-t border-border/70 p-4 text-xs text-muted-foreground">{t("ui.onlyAdminsAndSuperAdminsCan", "Only Admins can change feature flags.")}</p>}</section>
  </div>;
}