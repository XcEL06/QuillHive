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
  const { toast } = useToast();
  const [stars, setStars] = useState(0);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const key = `${pending.transactionType}-${pending.transactionId}`;

  async function submit() {
    if (stars < 1) {
      toast({ title: "Pick a star rating first", variant: "destructive" });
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
        title: "Review posted",
        description: `Thanks — ${pending.reviewee.displayName} has been notified. You can edit it for 14 days.`,
      });
      onDone();
    } catch (e: any) {
      toast({ title: "Review failed", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-xl border bg-card p-4">
      <div className="flex items-center gap-3">
        <Avatar className="h-10 w-10 shrink-0">
          <AvatarImage src={pending.reviewee.avatarUrl ?? undefined} alt="" />
          <AvatarFallback>{getInitials(pending.reviewee.displayName)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <p className="text-sm">
            Review{" "}
            <Link href={`/profile/${pending.reviewee.username}`} className="font-medium hover:underline">
              {pending.reviewee.displayName}
            </Link>
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {TYPE_LABELS[pending.transactionType]} · {pending.title}
          </p>
        </div>
      </div>
      <div className="mt-3">
        <StarsInput value={stars} onChange={setStars} name={`stars-${key}`} />
      </div>
      <label className="sr-only" htmlFor={`review-body-${key}`}>
        Your review of {pending.reviewee.displayName}
      </label>
      <Textarea
        id={`review-body-${key}`}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        maxLength={2000}
        rows={3}
        className="mt-2"
        placeholder="How was working together? Communication, quality, reliability…"
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{body.length}/2000</span>
        <Button size="sm" disabled={busy || stars < 1} onClick={() => void submit()}>
          Post review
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
    <div className="space-y-4">
      <section aria-label="Work awaiting your review">
        <h2 className="text-base font-semibold">Awaiting your review</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Reviews open after work is completed, one per person per job, service or collaboration.
        </p>
        {loading ? (
          <Skeleton className="mt-3 h-40 w-full" />
        ) : error ? (
          <p className="mt-3 text-sm text-muted-foreground">
            {error}{" "}
            <button type="button" className="underline" onClick={() => void load()}>Retry</button>
          </p>
        ) : pending.length === 0 ? (
          <p className="mt-3 rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
            Nothing waiting. When a job, service or collaboration is completed, you can review the
            other person here.
          </p>
        ) : (
          <ul className="mt-3 space-y-3">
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
      {user?.id ? <ReviewSection userId={user.id} heading="Reviews you've received" /> : null}
    </div>
  );
}
