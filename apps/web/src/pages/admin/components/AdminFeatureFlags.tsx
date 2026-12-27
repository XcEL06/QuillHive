import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { AlertTriangle } from "lucide-react";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";

const FLAG_METADATA: Record<string, { label: string; description: string; category: "Core" | "Future" }> = {
  registration_open: { label: "Registration Open", description: "Allow new accounts to register (email and social sign-up). On by default; existing users can still sign in when off.", category: "Core" },
  maintenance_mode: { label: "Maintenance Mode", description: "Block non-admin use and API writes while you work on the platform. Admins can still sign in and operate. Off by default.", category: "Core" },
  post_creation_enabled: { label: "Post Creation", description: "Allow creating posts, Sparks, polls and Motion uploads. On by default.", category: "Core" },
  quick_posts_enabled: { label: "Sparks (Quick Posts)", description: "Allow creating Sparks. On by default; existing Sparks stay readable when off.", category: "Core" },
  ai_tools_enabled: { label: "AI Tools", description: "Allow AI writing assistance for administrators. Off by default; requires AI provider configuration.", category: "Future" },
  polls_enabled: { label: "Polls", description: "Allow creating and voting in polls. On by default.", category: "Core" },
  motion_enabled: { label: "Motion (Video)", description: "Allow the Motion video feed and video uploads. Off by default.", category: "Future" },
  chains_enabled: { label: "Chains", description: "Allow collaborative Chains. Off by default.", category: "Future" },
  series_enabled: { label: "Series", description: "Allow Series pages and adding posts to a series. Off by default.", category: "Future" },
  highlights_enabled: { label: "Highlights", description: "Allow publishing and viewing Highlights via the API. Off by default.", category: "Future" },
  gallery_enabled: { label: "Gallery", description: "Show the Gallery page and API. Off by default; turning it off hides Gallery entirely.", category: "Core" },
  embed_enabled: { label: "Post Embeds & Link Previews", description: "Allow embed codes for posts and link previews in the editor. Off by default.", category: "Future" },
  creator_income_enabled: {
    label: "Creator Earnings (Income & Monetization)",
    description: "Master switch for ALL user earnings: income tracking, paid service listings and commissions, service checkout, hourly rates, earnings balances and withdrawal requests. Off by default — users cannot earn while off. Skills, availability and endorsements are not earnings and keep working either way. Boost and Create Ad payments are platform revenue and keep working either way. Existing earnings data is preserved and stays admin-readable while off.",
    category: "Core",
  },
  magic_link_enabled: { label: "Magic Link Sign-In", description: "Allow passwordless email sign-in links. Off by default.", category: "Core" },
  google_oauth_enabled: { label: "Google Sign-In", description: "Allow users to sign in or create an account with Google. Requires Google OAuth credentials. Off by default; super admins only.", category: "Core" },
  github_oauth_enabled: { label: "GitHub Sign-In", description: "Allow users to sign in or create an account with GitHub. Requires GitHub OAuth credentials. Off by default; super admins only.", category: "Core" },
  passkey_enabled: { label: "Passkeys", description: "Allow passkey registration and sign-in. Off by default; requires passkey RP configuration.", category: "Core" },
  referral_rewards_enabled: {
    label: "Referral Rewards",
    description: "Award trust score bonuses for valid referrals. Off by default - enable when ready.",
    category: "Future",
  },
  referral_program_enabled: {
    label: "User Referral Program",
    description: "Allow each user to share one reusable referral link and view the people they referred. Off by default; super admins only.",
    category: "Future",
  },
  quillhive_coins_enabled: {
    label: "QuillHive Coins",
    description: "Show automatically calculated user Coin balances based on trust, referrals, and original posts/comments. Coins are not cash. Off by default; super admins only.",
    category: "Future",
  },
  identity_verification_enabled: {
    label: "Identity Verification",
    description: "Expose identity verification when a supported provider is configured. Off by default.",
    category: "Future",
  },
  phone_verification_enabled: {
    label: "Phone Verification",
    description: "Expose phone verification only when an SMS provider is configured. Off by default.",
    category: "Future",
  },
  ads_enabled: {
    label: "Advertising (Create Ad & In-Feed Ads)",
    description: "Allow paid Create Ad campaigns, sponsored feed delivery, and consented Google AdSense in-feed ads. Off by default; only super admins can change this setting. Existing campaigns stay manageable while off. This is platform revenue, separate from Creator Earnings.",
    category: "Core",
  },
  boost_enabled: {
    label: "Boost (Paid Post Promotion)",
    description: "Allow new paid Boost checkouts and admin-granted boosts. On by default; only super admins can change this. Turning it off stops new purchases — already-paid boosts still fulfil, run, pause/resume and refund normally, so no paid time is stranded. Platform revenue, separate from Creator Earnings.",
    category: "Core",
  },
  profile_cv_enabled: {
    label: "Profile CV Downloads",
    description: "Allow users to download an ATS-friendly CV generated from their profile. Off by default; super admins only.",
    category: "Future",
  },
  profile_cv_premium_only: {
    label: "Require Premium for Profile CV Downloads",
    description: "When CV downloads are enabled, restrict them to premium members. Enable this when premium access is available; super admins only.",
    category: "Future",
  },
};

export default function AdminFeatureFlags({ token, toast, currentUser }: AdminProps) {
  const fetchAdmin = useAdminFetch(token);
  const queryClient = useQueryClient();
  const [features, setFeatures] = useState<Record<string, boolean>>({});
  useEffect(() => { void fetchAdmin("/api/admin/settings/features").then(setFeatures).catch((err) => toast({ title: "Could not load feature flags", description: err.message, variant: "destructive" })); }, [fetchAdmin, toast]);
  const canManageFlags = currentUser.role === "admin" || currentUser.role === "super_admin";
  const canManageOAuth = currentUser.role === "super_admin";
    const enabledCount = Object.values(features).filter(Boolean).length;
  const disabledCount = Object.keys(features).length - enabledCount;
  const requiresSuperAdmin = (key: string) => ["registration_open", "maintenance_mode", "creator_income_enabled", "magic_link_enabled", "google_oauth_enabled", "github_oauth_enabled", "passkey_enabled", "referral_program_enabled", "quillhive_coins_enabled", "identity_verification_enabled", "phone_verification_enabled", "ads_enabled", "boost_enabled", "profile_cv_enabled", "profile_cv_premium_only"].includes(key);
  const toggle = async (key: string, value: boolean) => { if (!canManageFlags || (requiresSuperAdmin(key) && !canManageOAuth) || !window.confirm(`${value ? "Enable" : "Disable"} ${FLAG_METADATA[key]?.label ?? "this feature"}?\n\n${FLAG_METADATA[key]?.description ?? "This applies platform-wide immediately."}`)) return; try { const updated = await fetchAdmin("/api/admin/settings/features", { method: "PATCH", body: JSON.stringify({ [key]: value }) }); setFeatures(updated); queryClient.setQueryData<Record<string, boolean>>(["feature-flags"], (current) => ({ ...current, [key]: value })); toast({ title: `${FLAG_METADATA[key]?.label ?? key} ${value ? "enabled" : "disabled"}` }); } catch (err: any) { toast({ title: "Could not update flag", description: err.message, variant: "destructive" }); } };
  return <div className="space-y-5">
    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <article className="rounded-xl border border-border/70 bg-background p-4 shadow-sm"><p className="text-xs text-muted-foreground">Available flags</p><p className="mt-2 text-2xl font-semibold">{Object.keys(features).length}</p></article>
      <article className="rounded-xl border border-border/70 bg-background p-4 shadow-sm"><p className="text-xs text-muted-foreground">Enabled</p><p className="mt-2 text-2xl font-semibold">{enabledCount}</p></article>
      <article className="rounded-xl border border-border/70 bg-background p-4 shadow-sm"><p className="text-xs text-muted-foreground">Disabled</p><p className="mt-2 text-2xl font-semibold">{disabledCount}</p></article>
      <article className="rounded-xl border border-border/70 bg-background p-4 shadow-sm"><p className="text-xs text-muted-foreground">Master switch</p><p className="mt-2 text-sm font-semibold">{features.creator_income_enabled ? "Creator income enabled" : "Creator income disabled"}</p></article>
    </section>
    <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm"><div className="flex items-center gap-2 border-b border-border/70 bg-muted/20 px-5 py-4"><AlertTriangle className="h-4 w-4 text-amber-500" /><p className="text-xs text-muted-foreground">Changes apply platform-wide and may affect active users. Registration, maintenance, income, sign-in providers, advertising, boost, and profile CV switches are limited to super admins.</p></div><div className="divide-y divide-border/60">{Object.entries(features).map(([key, value]) => { const metadata = FLAG_METADATA[key]; const superAdminOnly = requiresSuperAdmin(key); return <div key={key} className="flex items-center justify-between gap-4 px-5 py-4"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="font-mono text-sm">{metadata?.label ?? key}</span><Badge variant={value ? "default" : "outline"} className="text-[10px]">{value ? "Enabled" : "Off"}</Badge></div><p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">{metadata?.description ?? "Controls availability of this platform capability."}</p></div><Switch checked={value} disabled={!canManageFlags || (superAdminOnly && !canManageOAuth)} onCheckedChange={(v) => void toggle(key, v)} /></div>; })}</div>{!canManageFlags && <p className="border-t border-border/70 p-4 text-xs text-muted-foreground">Only admins and super admins can change feature flags.</p>}</section>
  </div>;
}