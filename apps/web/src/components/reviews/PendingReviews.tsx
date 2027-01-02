import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { apiFetch } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { useAuthStore } from "@/store/auth";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { getInitials } from "@/lib/utils";
import { StarsInput } from "./Stars";
import { ReviewSection } from "./ReviewSection";
import { useT } from "@/lib/i18n";

interface PendingReview {
  transactionType: "application" | "commission" | "collaboration_room";
  transactionId: number;
  title: string;
  completedAt: string | null;
  reviewee: {
    id: number;
    username: string;
    displayName: string;
    avatarUrl: string | null;
    isAi: boolean;
  };
}

const TYPE_LABELS: Record<PendingReview["transactionType"], string> = {
  application: "Completed job",
  commission: "Completed service",
  collaboration_room: "Completed collaboration",
};

function ReviewForm({
  pending,
  onDone,
}: {
  pending: PendingReview;
  onDone: () => void;
}) {
  const t = useT();
  const { toast } = useToast();
  const [stars, setStars] = useState(0);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const key = `${pending.transactionType}-${pending.transactionId}`;

  async function submit() {
    if (stars < 1) {
      toast({ title: t("ui.pickAStarRatingFirst", "Pick a star rating first"), variant: "destructive" });
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch("/api/reviews", {
        method: "POST",
        body: JSON.stringify({
          transactionType: pending.transactionType,
          transactionId: pending.transactionId,
          stars,
          body: body.trim(),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? "Could not post your review.");
      toast({
        title: t("ui.reviewPosted", "Review posted"),
        description: t("ui.thanksHasBeenNotifiedYouCan", "Thanks, {{v1}} has been notified. You can edit it for 14 days.", { v1: pending.reviewee.displayName }),
      });
      onDone();
    } catch (e: any) {
      toast({ title: t("ui.reviewFailed", "Review failed"), description: e?.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="space-y-4 rounded-xl border bg-card p-5 sm:p-6">
      <div className="flex items-center gap-3">
        <Avatar className="h-10 w-10 shrink-0">
          <AvatarImage src={pending.reviewee.avatarUrl ?? undefined} alt="" />
          <AvatarFallback>{getInitials(pending.reviewee.displayName)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <p className="text-sm">
            {t("ui.review", "Review")}{" "}
            <Link href={`/profile/${pending.reviewee.username}`} className="font-medium hover:underline">
              {pending.reviewee.displayName}
            </Link>
          </p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {TYPE_LABELS[pending.transactionType]} · {pending.title}
          </p>
        </div>
      </div>
      <div>
        <StarsInput value={stars} onChange={setStars} name={`stars-${key}`} />
      </div>
      <div className="space-y-1.5">
        <label className="text-sm font-medium" htmlFor={`review-body-${key}`}>
          {t("ui.yourReviewOf", "Your review of")} {pending.reviewee.displayName}
        </label>
        <Textarea
          id={`review-body-${key}`}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          maxLength={2000}
          rows={4}
          placeholder={t("ui.howWasWorkingTogetherCommunicationQuality", "How was working together? Communication, quality, reliability…")}
        />
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <span className="text-xs text-muted-foreground">{body.length}/2000</span>
        <Button size="sm" className="w-full sm:w-auto" disabled={busy || stars < 1} onClick={() => void submit()}>
          {t("ui.postReview", "Post review")}
        </Button>
      </div>
    </li>
  );
}

/**
 * Workspace "Reviews" tab: completed work awaiting your review, then
 * the reviews you have received. Works with creator earnings on or off.
 */
export function PendingReviews() {
  const t = useT();
  const { user } = useAuthStore();
  const [pending, setPending] = useState<PendingReview[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/reviews/pending");
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? "Could not load completed work.");
      setPending(Array.isArray(data.pending) ? data.pending : []);
    } catch (e: any) {
      setError(e?.message ?? "Could not load completed work.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <div className="space-y-6">
      <section aria-label={t("ui.workAwaitingYourReview", "Work awaiting your review")}>
        <h2 className="text-base font-semibold">{t("ui.awaitingYourReview", "Awaiting your review")}</h2>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          {t("ui.reviewsOpenAfterWorkIsCompleted", "Reviews open after work is completed, one per person per job, service or collaboration.")}
        </p>
        {loading ? (
          <Skeleton className="mt-4 h-40 w-full" />
        ) : error ? (
          <div className="mt-4 flex flex-col gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6" role="alert">
            <p className="text-sm leading-relaxed text-destructive">{error}</p>
            <button type="button" className="min-h-11 w-full rounded-md border border-input bg-background px-3 text-sm font-medium sm:w-auto" onClick={() => void load()}>{t("common.retry", "Retry")}</button>
          </div>
        ) : pending.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed p-5 text-sm leading-relaxed text-muted-foreground sm:p-6">
            {t("ui.nothingWaitingWhenAJobService", "Nothing waiting. When a job, service or collaboration is completed, you can review the other person here.")}
          </p>
        ) : (
          <ul className="mt-4 space-y-4">
            {pending.map((p) => (
              <ReviewForm
                key={`${p.transactionType}-${p.transactionId}`}
                pending={p}
                onDone={() => void load()}
              />
            ))}
          </ul>
        )}
      </section>
      {user?.id ? <ReviewSection userId={user.id} heading={t("ui.reviewsYouVeReceived", "Reviews you've received")} /> : null}
    </div>
  );
}
