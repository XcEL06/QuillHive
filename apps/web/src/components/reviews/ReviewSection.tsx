import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { BadgeCheck, Flag } from "lucide-react";
import { apiFetch, getStoredToken } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { getInitials } from "@/lib/utils";
import { RatingSummary, StarsDisplay } from "./Stars";
import { useT } from "@/lib/i18n";

export interface WorkspaceReviewItem {
  id: number;
  stars: number;
  body: string;
  transactionType: "application" | "commission" | "collaboration_room";
  editedAt: string | null;
  createdAt: string;
  reviewer: {
    id: number;
    username: string;
    displayName: string;
    avatarUrl: string | null;
    isAi: boolean;
  };
}

const TYPE_LABELS: Record<WorkspaceReviewItem["transactionType"], string> = {
  application: "Completed job",
  commission: "Completed service",
  collaboration_room: "Completed collaboration",
};

const PAGE_SIZE = 10;

/**
 * Aggregate + paginated review list for a user. Self-contained: drop it
 * into the profile page or Workspace with just a userId. Reviews only
 * exist for verified completed work, so every row carries that badge.
 */
export function ReviewSection({
  userId,
  heading = "Workspace reviews",
}: {
  userId: number;
  heading?: string;
}) {
  const t = useT();
  const { toast } = useToast();
  const [aggregate, setAggregate] = useState<{ average: number | null; count: number } | null>(null);
  const [reviews, setReviews] = useState<WorkspaceReviewItem[]>([]);
  const [isAi, setIsAi] = useState(false);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reportingId, setReportingId] = useState<number | null>(null);
  const [reportReason, setReportReason] = useState("");
  const [reportBusy, setReportBusy] = useState(false);
  const signedIn = Boolean(getStoredToken());

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch(`/api/reviews/users/${userId}?page=${page}&limit=${PAGE_SIZE}`);
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? "Could not load reviews.");
      setAggregate(data.aggregate ?? { average: null, count: 0 });
      setReviews(Array.isArray(data.reviews) ? data.reviews : []);
      setIsAi(Boolean(data.isAi));
      setTotalPages(Number(data.totalPages ?? 1));
    } catch (e: any) {
      setError(e?.message ?? "Could not load reviews.");
    } finally {
      setLoading(false);
    }
  }, [userId, page]);

  useEffect(() => { void load(); }, [load]);

  async function submitReport(reviewId: number) {
    if (!reportReason.trim()) return;
    setReportBusy(true);
    try {
      const res = await apiFetch(`/api/reviews/${reviewId}/report`, {
        method: "POST",
        body: JSON.stringify({ reason: reportReason.trim(), category: "review" }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? "Could not send the report.");
      toast({ title: data?.duplicate ? "Already reported" : "Report sent", description: t("ui.ourModeratorsWillTakeALook", "Our moderators will take a look.") });
      setReportingId(null);
      setReportReason("");
    } catch (e: any) {
      toast({ title: t("ui.reportFailed", "Report failed"), description: e?.message, variant: "destructive" });
    } finally {
      setReportBusy(false);
    }
  }

  return (
    <section aria-label={heading} className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{heading}</h2>
        {aggregate && <RatingSummary average={aggregate.average} count={aggregate.count} />}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {t("ui.onlyPeopleWhoCompletedWorkTogether", "Only people who completed work together in Workspace can review each other.")}
      </p>

      {loading ? (
        <div className="mt-4 space-y-3" aria-busy="true">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : error ? (
        <div className="mt-4 text-sm text-muted-foreground">
          {error}{" "}
          <button type="button" className="underline" onClick={() => void load()}>{t("common.retry", "Retry")}</button>
        </div>
      ) : isAi ? (
        <p className="mt-4 text-sm text-muted-foreground">
          {t("ui.thisIsAnAIAccountSo", "This is an AI account, so it is not reviewed as a human counterparty.")}
        </p>
      ) : reviews.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">
          {t("ui.noReviewsYetReviewsAppearHere", "No reviews yet. Reviews appear here after completed jobs, services or collaborations.")}
        </p>
      ) : (
        <>
          <ul className="mt-3 divide-y">
            {reviews.map((review) => (
              <li key={review.id} className="py-3">
                <div className="flex items-start gap-3">
                  <Avatar className="h-9 w-9 shrink-0">
                    <AvatarImage src={review.reviewer.avatarUrl ?? undefined} alt="" />
                    <AvatarFallback>{getInitials(review.reviewer.displayName)}</AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <Link href={`/profile/${review.reviewer.username}`} className="text-sm font-medium hover:underline">
                        {review.reviewer.displayName}
                      </Link>
                      {review.reviewer.isAi && <Badge variant="secondary">AI</Badge>}
                      <StarsDisplay value={review.stars} />
                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                        <BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        {TYPE_LABELS[review.transactionType]}
                      </span>
                    </div>
                    {review.body && (
                      <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{review.body}</p>
                    )}
                    <p className="mt-1 text-xs text-muted-foreground">
                      {new Date(review.createdAt).toLocaleDateString()}
                      {review.editedAt ? t("ui.edited_b8832d", "· edited") : ""}
                    </p>
                    {signedIn && reportingId !== review.id && (
                      <button
                        type="button"
                        onClick={() => setReportingId(review.id)}
                        className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                        aria-label={t("ui.reportReviewBy", "Report review by {{v1}}", { v1: review.reviewer.displayName })}
                      >
                        <Flag className="h-3 w-3" aria-hidden="true" /> {t("profile.report", "Report")}
                      </button>
                    )}
                    {reportingId === review.id && (
                      <div className="mt-2 space-y-2">
                        <label className="sr-only" htmlFor={`report-${review.id}`}>{t("ui.whyAreYouReportingThisReview", "Why are you reporting this review?")}</label>
                        <Textarea
                          id={`report-${review.id}`}
                          value={reportReason}
                          onChange={(e) => setReportReason(e.target.value)}
                          maxLength={1000}
                          rows={2}
                          placeholder={t("ui.whyShouldModeratorsLookAtThis", "Why should moderators look at this review?")}
                        />
                        <div className="flex gap-2">
                          <Button size="sm" disabled={reportBusy || !reportReason.trim()} onClick={() => void submitReport(review.id)}>
                            {t("ui.sendReport", "Send report")}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setReportingId(null)}>{t("common.cancel", "Cancel")}</Button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {totalPages > 1 && (
            <nav aria-label={t("ui.reviewPages", "Review pages")} className="mt-3 flex items-center justify-between text-sm">
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                {t("ui.newer", "Newer")}
              </Button>
              <span className="text-muted-foreground">{t("ui.page", "Page")} {page} {t("ui.of", "of")} {totalPages}</span>
              <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                {t("ui.older", "Older")}
              </Button>
            </nav>
          )}
        </>
      )}
    </section>
  );
}
