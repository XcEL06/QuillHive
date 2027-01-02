import { useCallback, useEffect, useState } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { Badge } from "@/components/ui/badge";
import { Users, Link2, BarChart3, Coins, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { adminLabel } from "./adminLabels";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import { useT } from "@/lib/i18n";

type ReferralData = {
  programEnabled: boolean;
  rewardsEnabled: boolean;
  referrers: Array<{ id: number; username: string; displayName: string; referredUserCount: number; inviteCodeCount: number; creditedCount?: number; flaggedCount?: number }>;
  inviteCodes: Array<{ createdBy: number; code: string; usedBy: number | null; createdAt: string }>;
  referralSources: Array<{ source: string; count: number }>;
  statusTotals: Array<{ status: string; total: number }>;
  recentAttributions: Array<{
    id: number; status: string; rewardBonus: number; createdAt: string;
    inviterId: number; inviterUsername: string; inviterDisplayName: string;
    referredId: number; referredUsername: string; referredDisplayName: string;
  }>;
};

const STATUS_LABELS: Record<string, string> = {
  credited: "Reward credited",
  rewards_disabled: "Counted · rewards off",
  daily_cap: "Counted · daily cap",
  lifetime_cap: "Counted · lifetime cap",
  attributed: "Counted (legacy)",
  flagged_self: "Flagged · self-referral",
  flagged_same_network: "Flagged · same network",
  inviter_unavailable: "Inviter unavailable",
};

type RewardAdminData = {
  coinsEnabled: boolean;
  users: Array<{ id: number; username: string; displayName: string; trustScore: number | null; referredCount: number; activityCount: number; trustCoins: number; referralCoins: number; activityCoins: number; totalCoins: number }>;
};

export default function AdminReferrals({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [data, setData] = useState<ReferralData | null>(null);
  const [rewardData, setRewardData] = useState<RewardAdminData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  const [rewardLoadError, setRewardLoadError] = useState<string | null>(null);
  const load = useCallback(() => {
    setLoadError(null);
    void fetchAdmin("/api/admin/referrals")
      .then(setData)
      .catch((err) => { setLoadError(err.message); toast({ title: t("admin.couldNotLoadReferralMetrics", "Could not load referral metrics"), description: err.message, variant: "destructive" }); });
    if (currentUser.role === "super_admin") {
      setRewardLoadError(null);
      void fetchAdmin("/api/admin/rewards")
        .then(setRewardData)
        .catch((err) => { setRewardLoadError(err.message); toast({ title: t("admin.couldNotLoadCoinDistributionData", "Could not load Coin distribution data"), description: err.message, variant: "destructive" }); });
    }
  }, [fetchAdmin, toast, currentUser.role]);
  useEffect(() => { load(); }, [load]);

  if (!data) return loadError
    ? <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-sm text-destructive" role="alert"><p>{t("admin.couldNotLoadReferralMetrics2", "Could not load referral metrics:")} {loadError}</p><Button variant="outline" className="mt-3 min-h-11 rounded-xl" onClick={load}>{t("common.tryAgain", "Try again")}</Button></div>
    : <div className="h-48 animate-pulse rounded-xl bg-muted" />;
  const statusTotal = (status: string) => data.statusTotals?.find((row) => row.status === status)?.total ?? 0;
  const flaggedTotal = statusTotal("flagged_self") + statusTotal("flagged_same_network");
  return <section className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-base font-semibold sm:text-lg">{t("admin.growthReferrals", "Growth / Referrals")}</h2><p className="text-sm text-muted-foreground">{t("admin.eachMemberHasOneReusableReferral", "Each member has one reusable referral link. Invite activity, attribution status, and credited users.")}</p></div><div className="flex flex-wrap gap-2"><Badge variant={data.programEnabled ? "default" : "outline"}>{data.programEnabled ? t("admin.programEnabled", "Program enabled") : t("admin.programDisabled", "Program disabled")}</Badge><Badge variant={data.rewardsEnabled ? "default" : "outline"}>{data.rewardsEnabled ? t("admin.rewardsEnabled", "Rewards enabled") : t("admin.rewardsDisabled", "Rewards disabled")}</Badge></div></div>
    {!data.programEnabled && <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-sm text-amber-700 dark:text-amber-300">{t("admin.theReferralProgramIsSwitchedOff", "The referral program is switched off: members cannot see or share a referral link, and new signups are not attributed. Past attributions below are unchanged. Enable it in Feature Flags when ready.")}</div>}
    {data.programEnabled && !data.rewardsEnabled && <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-sm text-amber-700 dark:text-amber-300">{t("admin.referralsAreAttributedAndCountedBut", "Referrals are attributed and counted, but trust-score rewards are disabled by the referral rewards switch.")}</div>}
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-4">
      <div className="min-w-0 rounded-xl border border-border/70 bg-background p-3 sm:p-4"><p className="text-lg font-semibold sm:text-2xl">{statusTotal("credited")}</p><p className="text-xs text-muted-foreground">{t("admin.rewardCreditedReferrals", "Reward-credited referrals")}</p></div>
      <div className="min-w-0 rounded-xl border border-border/70 bg-background p-3 sm:p-4"><p className="text-lg font-semibold sm:text-2xl">{statusTotal("daily_cap") + statusTotal("lifetime_cap")}</p><p className="text-xs text-muted-foreground">{t("admin.countedPastARewardCap", "Counted past a reward cap")}</p></div>
      <div className="min-w-0 rounded-xl border border-border/70 bg-background p-3 sm:p-4"><ShieldAlert className="h-5 w-5 text-amber-500" /><p className="mt-1 text-lg font-semibold sm:text-2xl">{flaggedTotal}</p><p className="text-xs text-muted-foreground">{t("admin.flaggedSelfSameNetworkAttemptsNot", "Flagged self / same-network attempts (not attributed)")}</p></div>
      <div className="min-w-0 rounded-xl border border-border/70 bg-background p-3 sm:p-4"><p className="text-lg font-semibold sm:text-2xl">{statusTotal("rewards_disabled")}</p><p className="text-xs text-muted-foreground">{t("admin.countedWhileRewardsWereOff", "Counted while rewards were off")}</p></div>
    </div>
    <div className="grid grid-cols-3 gap-2 sm:gap-4">
      <div className="min-w-0 rounded-xl border border-border/70 bg-background p-3 sm:p-4"><Users className="h-5 w-5 text-primary" /><p className="mt-3 text-lg font-semibold sm:text-2xl">{data.referrers.length}</p><p className="text-xs text-muted-foreground">{t("admin.topReferrersReturnedMax100", "Top referrers returned (max 100)")}</p></div>
      <div className="min-w-0 rounded-xl border border-border/70 bg-background p-3 sm:p-4"><Link2 className="h-5 w-5 text-primary" /><p className="mt-3 text-lg font-semibold sm:text-2xl">{data.inviteCodes.length}</p><p className="text-xs text-muted-foreground">{t("admin.recentInviteCodesReturnedMax200", "Recent invite codes returned (max 200)")}</p></div>
      <div className="min-w-0 rounded-xl border border-border/70 bg-background p-3 sm:p-4"><BarChart3 className="h-5 w-5 text-primary" /><p className="mt-3 text-lg font-semibold sm:text-2xl">{data.referralSources.length}</p><p className="text-xs text-muted-foreground">{t("admin.trackedSourceLabels", "Tracked source labels")}</p></div>
    </div>
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="overflow-hidden rounded-xl border border-border/70 bg-background"><div className="border-b border-border/70 px-4 py-3 sm:px-5"><h3 className="text-sm font-semibold">{t("admin.topReferrers", "Top referrers")}</h3><p className="text-xs text-muted-foreground">{t("admin.membersWhoBroughtTheMostPeople", "Members who brought the most people in. Open one to inspect the account.")}</p></div><div className="divide-y divide-border/60">{data.referrers.length === 0 ? <p className="p-5 text-sm text-muted-foreground">{t("admin.noReferredAccountsYet", "No referred accounts yet.")}</p> : data.referrers.map((referrer) => <button key={referrer.id} type="button" onClick={() => setInspectTarget({ kind: "user", id: referrer.id })} aria-label={t("ui.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: referrer.displayName || referrer.username })} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-start hover:bg-muted/40 sm:px-5"><span className="min-w-0"><span className="block truncate text-sm font-medium">{referrer.displayName || referrer.username}</span><span className="block truncate text-xs text-muted-foreground">@{referrer.username}</span></span><span className="flex shrink-0 flex-wrap justify-end gap-1"><Badge variant="secondary">{referrer.referredUserCount} referred</Badge>{typeof referrer.creditedCount === "number" && <Badge variant="outline">{referrer.creditedCount} rewarded</Badge>}{Boolean(referrer.flaggedCount) && <Badge variant="destructive">{referrer.flaggedCount} flagged</Badge>}</span></button>)}</div></div>
      <div className="overflow-hidden rounded-xl border border-border/70 bg-background"><div className="border-b border-border/70 px-4 py-3 sm:px-5"><h3 className="text-sm font-semibold">{t("admin.referralSources", "Referral sources")}</h3><p className="text-xs text-muted-foreground">{t("admin.whereNewMembersSaidTheyFound", "Where new members said they found QuillHive.")}</p></div><div className="divide-y divide-border/60">{data.referralSources.length === 0 ? <p className="p-5 text-sm text-muted-foreground">{t("admin.noReferralSourcesRecordedYet", "No referral sources recorded yet.")}</p> : data.referralSources.map((source) => <div key={source.source} className="flex items-center justify-between px-5 py-3"><span className="min-w-0 truncate text-sm">{adminLabel(source.source)}</span><Badge variant="outline">{source.count}</Badge></div>)}</div></div>
    </div>
    <div className="overflow-hidden rounded-xl border border-border/70 bg-background"><div className="border-b border-border/70 px-4 py-3 sm:px-5"><h3 className="text-sm font-semibold">{t("admin.recentReferralAttributions", "Recent referral attributions")}</h3><p className="text-xs text-muted-foreground">{t("admin.latestSignupsThatPresentedAReferral", "Latest signups that presented a referral code, including flagged attempts that were not attributed or rewarded. Open an account to inspect it.")}</p></div><div className="divide-y divide-border/60">{!data.recentAttributions?.length ? <p className="p-5 text-sm text-muted-foreground">{t("admin.noReferralAttributionsYet", "No referral attributions yet.")}</p> : data.recentAttributions.slice(0, 25).map((row) => <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"><div className="min-w-0 text-sm"><button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: row.inviterId })}>{row.inviterDisplayName || row.inviterUsername}</button><span className="text-muted-foreground"> → </span><button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: row.referredId })}>{row.referredDisplayName || row.referredUsername}</button><p className="text-xs text-muted-foreground"><Timestamp value={row.createdAt} mode="datetime" />{row.rewardBonus > 0 ? t("admin.trustBonus", "· +{{v1}} trust bonus", { v1: row.rewardBonus }) : ""}</p></div><Badge variant={row.status.startsWith("flagged") ? "destructive" : row.status === "credited" ? "default" : "outline"}>{STATUS_LABELS[row.status] ?? row.status}</Badge></div>)}</div></div>
    <div className="overflow-hidden rounded-xl border border-border/70 bg-background"><div className="border-b border-border/70 px-4 py-3 sm:px-5"><h3 className="text-sm font-semibold">{t("admin.recentInviteCodes", "Recent invite codes")}</h3><p className="text-xs text-muted-foreground">{t("admin.latestCodesAndWhetherTheyHave", "Latest codes and whether they have been used.")}</p></div><div className="divide-y divide-border/60">{data.inviteCodes.length === 0 ? <p className="p-5 text-sm text-muted-foreground">{t("admin.noInviteCodesCreatedYet", "No invite codes created yet.")}</p> : data.inviteCodes.slice(0, 12).map((invite) => <div key={invite.code} className="flex items-center justify-between gap-3 px-5 py-3"><div><p className="font-mono text-sm">{invite.code}</p><p className="text-xs text-muted-foreground">{t("ui.created", "Created")} <Timestamp value={invite.createdAt} mode="date" /> {t("ui.by_df3f07", "by")} <button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: invite.createdBy })}>{t("admin.account", "account #")}{invite.createdBy}</button></p></div><Badge variant={invite.usedBy ? "default" : "outline"}>{invite.usedBy ? t("admin.used", "Used") : t("admin.unused", "Unused")}</Badge></div>)}</div></div>
    {currentUser.role === "super_admin" && (
      <section className="space-y-4 rounded-xl border border-amber-500/25 bg-background p-5">
        <div className="flex items-start gap-3"><Coins className="mt-1 h-5 w-5 shrink-0 text-amber-500" /><div><h3 className="font-semibold">{t("admin.quillHiveCoinBalances", "QuillHive Coin balances")}</h3><p className="mt-1 text-sm text-muted-foreground">{t("admin.balancesUpdateAutomatically1CoinPer", "Balances update automatically: 1 Coin per trust-score point (up to 100), 10 per non-deleted referred account (up to 500), and 1 per 5 original posts/comments (up to 200). Coins are platform points, not cash.")}</p></div></div>
        {!rewardData ? (rewardLoadError ? <div><p role="alert" className="text-sm text-destructive">{t("admin.couldNotLoadCoinDistributionData2", "Could not load Coin distribution data:")} {rewardLoadError}</p><Button variant="outline" className="mt-3 min-h-11 rounded-xl" onClick={load}>{t("common.tryAgain", "Try again")}</Button></div> : <p className="text-sm text-muted-foreground">{t("admin.loadingBalanceData", "Loading balance data…")}</p>) : !rewardData.coinsEnabled ? <p className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-3 text-sm text-amber-700 dark:text-amber-300">{t("admin.coinBalancesAreHiddenForUsers", "Coin balances are hidden for users. Enable QuillHive Coins in Feature Flags to calculate and display balances.")}</p> : (
          <div className="overflow-x-auto rounded-lg border border-border/70">
            <table className="w-full min-w-[680px] text-start text-sm">
              <thead className="bg-muted/40 text-xs text-muted-foreground"><tr><th className="px-4 py-3">{t("admin.user", "User")}</th><th className="px-4 py-3">{t("ui.trust", "Trust")}</th><th className="px-4 py-3">{t("admin.referrals", "Referrals")}</th><th className="px-4 py-3">{t("admin.activity", "Activity")}</th><th className="px-4 py-3 text-end">{t("admin.coins", "Coins")}</th></tr></thead>
              <tbody className="divide-y divide-border/60">
                {rewardData.users.map(user => <tr key={user.id}>
                  <td className="px-4 py-3"><button type="button" onClick={() => setInspectTarget({ kind: "user", id: user.id })} className="font-medium text-primary hover:underline">{user.displayName || user.username}</button><p className="text-xs text-muted-foreground">@{user.username}</p></td>
                  <td className="px-4 py-3">{user.trustScore ?? "-"} <span className="text-xs text-muted-foreground">(+{user.trustCoins})</span></td>
                  <td className="px-4 py-3">{user.referredCount} <span className="text-xs text-muted-foreground">(+{user.referralCoins})</span></td>
                  <td className="px-4 py-3">{user.activityCount} posts/comments <span className="text-xs text-muted-foreground">(+{user.activityCoins})</span></td>
                  <td className="px-4 py-3 text-end font-semibold tabular-nums">{user.totalCoins} QHC</td>
                </tr>)}
                {!rewardData.users.length && <tr><td colSpan={5} className="px-4 py-6 text-center text-muted-foreground">{t("admin.noEligibleAccountsFound", "No eligible accounts found.")}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </section>
    )}
    <AdminInspectDrawer target={inspectTarget} onClose={() => setInspectTarget(null)} token={token} toast={toast} currentUser={currentUser} />
  </section>;
}