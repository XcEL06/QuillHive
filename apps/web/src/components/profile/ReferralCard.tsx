import { useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import { Copy, Gift, Loader2, Share2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { apiFetch, copyTextToClipboard, getApiErrorMessage, getStoredToken } from '@/lib/api';
import { useFeature } from '@/lib/features';
import { useToast } from '@/hooks/use-toast';

interface ReferralSummary {
  enabled: boolean;
  rewardsEnabled: boolean;
  referral: { code: string; shareUrl: string } | null;
  counts: { total: number; credited: number; creditedToday: number; capped: number; flagged: number };
  caps: { rewardedPerDay: number; rewardedLifetime: number };
  nextMilestone: number | null;
}

/**
 * Own-profile referral card: the member's unique link, how many people
 * joined through it, and the reward status. Only rendered on your own
 * profile (never on someone else's), and only while the referral
 * program is switched on.
 */
export function ReferralCard() {
  const { toast } = useToast();
  const programEnabled = useFeature('referral_program_enabled');
  const [summary, setSummary] = useState<ReferralSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const token = getStoredToken();
      const res = await apiFetch('/api/rewards/mine', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load your referral link.'));
      setSummary(await res.json() as ReferralSummary);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load your referral link.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (programEnabled) void load();
    else setLoading(false);
  }, [programEnabled, load]);

  if (!programEnabled) return null;

  const copyLink = async () => {
    if (!summary?.referral) return;
    try {
      await copyTextToClipboard(summary.referral.shareUrl);
      toast({ title: 'Referral link copied' });
    } catch {
      toast({ title: 'Could not copy the link. Copy it from the field instead.', variant: 'destructive' });
    }
  };

  const shareLink = async () => {
    if (!summary?.referral) return;
    if (typeof navigator !== 'undefined' && 'share' in navigator) {
      try {
        await navigator.share({
          title: 'Join me on QuillHive',
          text: 'Join me on QuillHive, your quill is your voice, your hive is where it grows.',
          url: summary.referral.shareUrl,
        });
        return;
      } catch {
        // User dismissed the share sheet, or sharing failed: fall through
        // to copying so the button always does something useful.
      }
    }
    await copyLink();
  };

  return (
    <section className="rounded-2xl border border-border/60 bg-card p-4" data-testid="profile-referral-card" aria-labelledby="profile-referral-heading">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <Gift className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="profile-referral-heading" className="font-semibold">Invite friends, grow your hive</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Your personal referral link. When someone joins through it, they are counted here
            {summary?.rewardsEnabled
              ? ` and you earn a reward (up to ${summary.caps.rewardedPerDay} rewarded referrals a day, ${summary.caps.rewardedLifetime} in total).`
              : '. Rewards are currently switched off, but referrals still count.'}
          </p>
        </div>
      </div>

      {loading ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading your referral link…
        </p>
      ) : loadError ? (
        <div className="mt-4">
          <p role="alert" className="text-sm text-destructive">{loadError}</p>
          <Button variant="outline" className="mt-3 min-h-11 rounded-xl" onClick={() => void load()}>Try again</Button>
        </div>
      ) : summary?.referral ? (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-lg bg-muted px-3 py-2 text-sm">{summary.referral.shareUrl}</code>
            <Button variant="outline" className="min-h-11 rounded-xl" onClick={() => void copyLink()}>
              <Copy className="me-2 h-4 w-4" aria-hidden /> Copy link
            </Button>
            <Button className="min-h-11 rounded-xl" onClick={() => void shareLink()}>
              <Share2 className="me-2 h-4 w-4" aria-hidden /> Share
            </Button>
          </div>
          <dl className="mt-4 grid grid-cols-3 gap-3 text-center">
            <div className="rounded-xl bg-muted/40 px-2 py-3">
              <dt className="text-xs text-muted-foreground">Joined via you</dt>
              <dd className="text-lg font-semibold tabular-nums">{summary.counts.total}</dd>
            </div>
            <div className="rounded-xl bg-muted/40 px-2 py-3">
              <dt className="text-xs text-muted-foreground">Rewarded</dt>
              <dd className="text-lg font-semibold tabular-nums">{summary.counts.credited}</dd>
            </div>
            <div className="rounded-xl bg-muted/40 px-2 py-3">
              <dt className="text-xs text-muted-foreground">Next milestone</dt>
              <dd className="text-lg font-semibold tabular-nums">{summary.nextMilestone ?? '-'}</dd>
            </div>
          </dl>
          {summary.counts.flagged > 0 && (
            <p className="mt-3 text-xs text-muted-foreground">
              {summary.counts.flagged} signup{summary.counts.flagged === 1 ? '' : 's'} through your link
              {' '}could not be counted (for example, signing up from your own network). An admin can review these.
            </p>
          )}
          <p className="mt-3 text-sm">
            <Link href="/settings#invites" className="font-medium text-primary hover:underline">
              See who joined and your full reward status
            </Link>
          </p>
        </>
      ) : (
        <p className="mt-4 text-sm text-muted-foreground">Your referral link is unavailable right now. Please try again later.</p>
      )}
    </section>
  );
}
