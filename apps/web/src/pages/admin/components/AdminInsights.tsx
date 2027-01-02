import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { adminLabel } from "./adminLabels";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import { useT } from "@/lib/i18n";

type ReportRow = {
  id: number; reason: string; targetType: string; targetId: number;
  category: string | null; priority: string | null; createdAt: string;
  reporterUsername: string | null;
};
type ReportedReviewRow = {
  id: number; stars: number; body: string; status: string;
  reviewerId: number; revieweeId: number; transactionType: string;
  pendingReports: number; createdAt: string; hiddenReason?: string | null;
};
type NoteRow = {
  id: number; note: string; createdAt: string;
  adminUsername: string | null; adminDisplayName: string | null;
};

/**
 * Surfaces the previously API-only admin endpoints: grouped reports,
 * internal notes, behavior/reputation events and the
 * translation cache. Each panel loads independently and shows its own
 * error (permission failures included) instead of an empty state.
 */
export default function AdminInsights({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [grouped, setGrouped] = useState<{ high: ReportRow[]; medium: ReportRow[]; low: ReportRow[] } | null>(null);
  const [groupedError, setGroupedError] = useState<string | null>(null);
  const [behavior, setBehavior] = useState<any[] | null>(null);
  const [reputation, setReputation] = useState<any[] | null>(null);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [cache, setCache] = useState<any[] | null>(null);
  const [cacheError, setCacheError] = useState<string | null>(null);
  const [reportedReviews, setReportedReviews] = useState<ReportedReviewRow[] | null>(null);
  const [reportedReviewsError, setReportedReviewsError] = useState<string | null>(null);
  const [reviewActingId, setReviewActingId] = useState<number | null>(null);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);

  const [noteTargetType, setNoteTargetType] = useState("user");
  const [noteTargetId, setNoteTargetId] = useState("");
  const [notes, setNotes] = useState<NoteRow[] | null>(null);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [newNote, setNewNote] = useState("");

  const loadAll = useCallback(() => {
    void fetchAdmin("/api/admin/reports/grouped")
      .then((data) => { setGrouped(data); setGroupedError(null); })
      .catch((err) => setGroupedError(err instanceof Error ? err.message : "Could not load grouped reports."));
    void Promise.all([
      fetchAdmin("/api/admin/behavior-events?limit=25"),
      fetchAdmin("/api/admin/reputation-events?limit=25"),
    ]).then(([b, r]) => { setBehavior(b.rows ?? []); setReputation(r.rows ?? []); setEventsError(null); })
      .catch((err) => setEventsError(err instanceof Error ? err.message : "Could not load events."));
    void fetchAdmin("/api/reviews/admin/reported?limit=50")
      .then((data) => { setReportedReviews(data.reviews ?? []); setReportedReviewsError(null); })
      .catch((err) => setReportedReviewsError(err instanceof Error ? err.message : "Could not load reported reviews."));
    void fetchAdmin("/api/admin/translation-cache?limit=25")
      .then((data) => { setCache(data.rows ?? []); setCacheError(null); })
      .catch((err) => setCacheError(err instanceof Error ? err.message : "Could not load translation cache."));
  }, [fetchAdmin]);

  useEffect(() => { loadAll(); }, [loadAll]);

  const loadNotes = async () => {
    const id = Number(noteTargetId);
    if (!Number.isInteger(id) || id <= 0) { setNotesError("Enter a positive target ID."); return; }
    try {
      const data = await fetchAdmin(`/api/admin/notes/${noteTargetType}/${id}`);
      setNotes(data.notes ?? []);
      setNotesError(null);
    } catch (err) {
      setNotes(null);
      setNotesError(err instanceof Error ? err.message : "Could not load notes.");
    }
  };

  const addNote = async () => {
    const id = Number(noteTargetId);
    if (!newNote.trim() || !Number.isInteger(id) || id <= 0) return;
    try {
      await fetchAdmin("/api/admin/notes", {
        method: "POST",
        body: JSON.stringify({ targetType: noteTargetType, targetId: id, note: newNote.trim() }),
      });
      setNewNote("");
      toast({ title: t("ui.noteAdded", "Note added") });
      void loadNotes();
    } catch (err) {
      toast({ title: t("ui.couldNotAddNote", "Could not add note"), description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    }
  };

  const panel = "rounded-2xl border border-border bg-card p-4 space-y-3";
  const errorBox = (message: string) => (
    <div role="alert" className="space-y-2">
      <p className="text-sm text-destructive">{message}</p>
      <Button type="button" variant="outline" size="sm" onClick={loadAll}>{t("common.retry", "Retry")}</Button>
    </div>
  );

  const actOnReview = async (review: ReportedReviewRow, action: "hide" | "unhide") => {
    setReviewActingId(review.id);
    try {
      const data = await fetchAdmin(`/api/reviews/admin/${review.id}/${action}`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      const updated = data.review as ReportedReviewRow | undefined;
      setReportedReviews((prev) => prev?.map((row) =>
        row.id === review.id
          ? { ...row, status: updated?.status ?? (action === "hide" ? "hidden" : "visible"), pendingReports: action === "hide" ? 0 : row.pendingReports }
          : row) ?? prev);
      toast({ title: action === "hide" ? "Review hidden" : "Review restored" });
    } catch (err) {
      toast({ title: t("ui.couldNotUpdateReview", "Could not update review"), description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    } finally {
      setReviewActingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <section className={panel} aria-label={t("ui.reportedWorkspaceReviews", "Reported workspace reviews")}>
        <h2 className="font-semibold">{t("ui.reportedWorkspaceReviews", "Reported workspace reviews")}</h2>
        <p className="text-xs text-muted-foreground">
          {t("ui.reviewsWithPendingReportsPlusAlready", "Reviews with pending reports, plus already-hidden ones. Hiding removes a review from profiles, aggregates and Trust; it is never deleted.")}
        </p>
        {reportedReviewsError ? errorBox(reportedReviewsError) : !reportedReviews
          ? <p className="text-sm text-muted-foreground">{t("settings.loading", "Loading…")}</p>
          : reportedReviews.length === 0
            ? <p className="text-sm text-muted-foreground">{t("ui.noReportedOrHiddenReviews", "No reported or hidden reviews.")}</p>
            : <ul className="space-y-2">{reportedReviews.map((review) => (
                <li key={review.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border/60 p-3 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{review.stars}{t("ui.review_cc0247", "★ review")}</span>
                    <Badge variant={review.status === "hidden" ? "destructive" : "secondary"} className="ms-2">{adminLabel(review.status)}</Badge>
                    {review.pendingReports > 0 && (
                      <Badge variant="outline" className="ms-1">{review.pendingReports} {t("ui.pendingReport", "pending report")}{review.pendingReports === 1 ? "" : "s"}</Badge>
                    )}
                    <span className="block whitespace-pre-wrap break-words text-muted-foreground">{review.body || t("ui.noWrittenReview", "(no written review)")}</span>
                    <span className="block text-xs text-muted-foreground">
                      {t("ui.reviewer", "reviewer")} <button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: review.reviewerId })}>#{review.reviewerId}</button> {t("ui.reviewee", "→ reviewee")} <button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: review.revieweeId })}>#{review.revieweeId}</button> · {adminLabel(review.transactionType)} · {new Date(review.createdAt).toLocaleString()}
                      {review.hiddenReason ? t("ui.hidden_3702bb", "· hidden: {{v1}}", { v1: review.hiddenReason }) : ""}
                    </span>
                  </span>
                  {review.status === "hidden" ? (
                    <Button type="button" size="sm" variant="outline" disabled={reviewActingId === review.id}
                      onClick={() => void actOnReview(review, "unhide")}>{t("ui.unhide", "Unhide")}</Button>
                  ) : (
                    <Button type="button" size="sm" variant="outline" className="text-destructive" disabled={reviewActingId === review.id}
                      onClick={() => void actOnReview(review, "hide")}>{t("ui.hide", "Hide")}</Button>
                  )}
                </li>
              ))}</ul>}
      </section>

      <section className={panel} aria-label={t("ui.groupedReports", "Grouped reports")}>
        <h2 className="font-semibold">{t("ui.pendingReportsByPriority", "Pending reports by priority")}</h2>
        <p className="text-xs text-muted-foreground">{t("ui.fullReportReasonOnEveryRow", "Full report reason on every row. Open the reported post or account for exact evidence without leaving Admin. Private messages are excluded.")}</p>
        {groupedError ? errorBox(groupedError) : !grouped ? <p className="text-sm text-muted-foreground">{t("settings.loading", "Loading…")}</p> : (
          <div className="grid grid-cols-3 gap-2 sm:gap-4">
            {(["high", "medium", "low"] as const).map((bucket) => (
              <div key={bucket}>
                <h3 className="mb-2 flex items-center gap-2 text-sm font-medium">
                  {adminLabel(bucket)} {t("ui.priority_b98829", "priority")} <Badge variant={bucket === "high" ? "destructive" : "secondary"}>{grouped[bucket].length}</Badge>
                </h3>
                {grouped[bucket].length === 0
                  ? <p className="text-xs text-muted-foreground">{t("ui.nonePending", "None pending.")}</p>
                  : <ul className="space-y-2">{grouped[bucket].slice(0, 10).map((report) => (
                      <li key={report.id} className="rounded-lg border border-border/60 p-2 text-xs">
                        <span className="font-medium">{adminLabel(report.targetType)} #{report.targetId}</span>
                        {report.category ? ` · ${adminLabel(report.category)}` : ""}
                        <span className="block whitespace-pre-wrap break-words text-muted-foreground">{report.reason}</span>
                        <span className="block text-muted-foreground">{t("ui.by_5485c7", "by @")}{report.reporterUsername ?? t("ui.unknown_ad921d", "unknown")} · {new Date(report.createdAt).toLocaleString()}</span>
                        {(report.targetType === "post" || report.targetType === "user" || report.targetType === "group") && (
                          <button type="button" className="mt-1 font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: report.targetType as "post" | "user" | "group", id: report.targetId })}>
                            {t("ui.viewFullEvidence", "View full evidence")}
                          </button>
                        )}
                        {report.targetType === "message" && (
                          <span className="mt-1 block text-muted-foreground">{t("admin.privateMessageContentIsNeverShown2", "Private-message content is never shown in Admin.")}</span>
                        )}
                      </li>
                    ))}</ul>}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className={panel} aria-label={t("ui.internalNotes", "Internal notes")}>
        <h2 className="font-semibold">{t("ui.internalNotes", "Internal notes")}</h2>
        <p className="text-xs text-muted-foreground">{t("ui.privateStaffNotesOnAUser", "Private staff notes on a user, post, comment, group or report. Never shown to members.")}</p>
        <div className="flex flex-wrap gap-2">
          <select value={noteTargetType} onChange={(e) => setNoteTargetType(e.target.value)} className="rounded-md border border-input bg-background px-3 py-2 text-sm" aria-label={t("ui.noteTargetType", "Note target type")}>
            {["user", "post", "comment", "group", "report"].map((type) => <option key={type} value={type}>{adminLabel(type)}</option>)}
          </select>
          <Input value={noteTargetId} onChange={(e) => setNoteTargetId(e.target.value)} placeholder={t("ui.targetID", "Target ID")} inputMode="numeric" className="w-32" />
          <Button size="sm" type="button" variant="outline" onClick={() => void loadNotes()}>{t("ui.loadNotes", "Load notes")}</Button>
          {(noteTargetType === "user" || noteTargetType === "post" || noteTargetType === "group") && Number(noteTargetId) > 0 && (
            <Button size="sm" type="button" variant="outline" onClick={() => setInspectTarget({ kind: noteTargetType as "user" | "post" | "group", id: Number(noteTargetId) })}>{t("admin.inspect", "Inspect")} {noteTargetType}</Button>
          )}
        </div>
        {notesError && <p role="alert" className="text-sm text-destructive">{notesError}</p>}
        {notes && (notes.length === 0
          ? <p className="text-sm text-muted-foreground">{t("ui.noNotesOnThisTargetYet", "No notes on this target yet.")}</p>
          : <ul className="space-y-2">{notes.map((note) => (
              <li key={note.id} className="flex items-start justify-between gap-3 rounded-lg border border-border/60 p-3 text-sm">
                <span>
                  {note.note}
                  <span className="block text-xs text-muted-foreground">
                    {note.adminDisplayName || note.adminUsername || t("ui.staff", "Staff")} · {new Date(note.createdAt).toLocaleString()}
                  </span>
                </span>
                <Button type="button" size="sm" variant="ghost" className="h-8 shrink-0 px-2.5 text-xs text-destructive" aria-label={`${t("common.delete", "Delete")}: ${note.note.slice(0, 60)}`} title={`${t("common.delete", "Delete")}: ${note.note.slice(0, 60)}`} onClick={async () => {
                  try {
                    await fetchAdmin(`/api/admin/notes/${note.id}`, { method: "DELETE" });
                    setNotes((prev) => prev?.filter((row) => row.id !== note.id) ?? prev);
                  } catch (err) {
                    toast({ title: t("ui.couldNotDeleteNote", "Could not delete note"), description: err instanceof Error ? err.message : undefined, variant: "destructive" });
                  }
                }}>{t("common.delete", "Delete")}</Button>
              </li>
            ))}</ul>)}
        <Textarea value={newNote} onChange={(e) => setNewNote(e.target.value)} placeholder={t("ui.addAnInternalNote", "Add an internal note…")} rows={2} maxLength={4000} />
        <Button size="sm" type="button" disabled={!newNote.trim() || !noteTargetId} onClick={() => void addNote()}>{t("ui.addNote", "Add note")}</Button>
      </section>

      <div className="grid gap-4">
        <section className={panel} aria-label={t("ui.translationCache", "Translation cache")}>
          <h2 className="font-semibold">{t("ui.translationCache", "Translation cache")}</h2>
          <p className="text-xs text-muted-foreground">{t("ui.cachedTranslationsAndHowOftenEach", "Cached translations and how often each is reused.")}</p>
          {cacheError ? errorBox(cacheError) : !cache ? <p className="text-sm text-muted-foreground">{t("settings.loading", "Loading…")}</p> : cache.length === 0
            ? <p className="text-sm text-muted-foreground">{t("ui.cacheIsEmpty", "Cache is empty.")}</p>
            : <ul className="space-y-2 text-xs">{cache.map((row) => (
                <li key={row.id} className="flex items-start justify-between gap-2 rounded-lg border border-border/60 p-2">
                  <span className="min-w-0">
                    <span className="font-medium">{row.sourceLang} → {row.targetLang}</span> · {row.hitCount} {t("ui.hits", "hits")}
                    <span className="block truncate text-muted-foreground">{row.preview}</span>
                  </span>
                  {currentUser.role === "super_admin" && (
                    <Button type="button" size="sm" variant="ghost" className="h-8 shrink-0 px-2.5 text-xs text-destructive" aria-label={`${t("ui.invalidate", "Invalidate")}: ${row.sourceLang} → ${row.targetLang}`} title={`${t("ui.invalidate", "Invalidate")}: ${row.sourceLang} → ${row.targetLang}`} onClick={async () => {
                      try {
                        await fetchAdmin(`/api/admin/translation-cache?id=${row.id}`, { method: "DELETE" });
                        setCache((prev) => prev?.filter((entry) => entry.id !== row.id) ?? prev);
                      } catch (err) {
                        toast({ title: t("ui.couldNotInvalidateEntry", "Could not invalidate entry"), description: err instanceof Error ? err.message : undefined, variant: "destructive" });
                      }
                    }}>{t("ui.invalidate", "Invalidate")}</Button>
                  )}
                </li>
              ))}</ul>}
        </section>
      </div>

      <section className={panel} aria-label={t("ui.behaviorAndReputationEvents", "Behavior and reputation events")}>
        <h2 className="font-semibold">{t("ui.recentBehaviorReputationEvents", "Recent behavior & reputation events")}</h2>
          <p className="text-xs text-muted-foreground">{t("ui.latestTrustRelatedSignalsAcrossAccounts", "Latest trust-related signals across accounts.")}</p>
        {eventsError ? errorBox(eventsError) : !behavior || !reputation
          ? <p className="text-sm text-muted-foreground">{t("settings.loading", "Loading…")}</p>
          : (
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <h3 className="mb-2 text-sm font-medium">{t("ui.behavior", "Behavior")}</h3>
                {behavior.length === 0 ? <p className="text-xs text-muted-foreground">{t("ui.noEventsRecorded", "No events recorded.")}</p>
                  : <ul className="space-y-1 text-xs">{behavior.map((row) => (
                      <li key={row.id} className="rounded-lg border border-border/60 p-2">
                        <span className="font-medium">{adminLabel(row.eventType)}</span> · {adminLabel(row.severity)}  {t("admin.severity", "severity ·")} {row.userId ? <button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: row.userId })}>@{row.username ?? row.userId}</button> : `@${row.username ?? row.userId}`}
                        <span className="block text-muted-foreground">{new Date(row.createdAt).toLocaleString()}</span>
                      </li>
                    ))}</ul>}
              </div>
              <div>
                <h3 className="mb-2 text-sm font-medium">{t("ui.reputation", "Reputation")}</h3>
                {reputation.length === 0 ? <p className="text-xs text-muted-foreground">{t("ui.noEventsRecorded", "No events recorded.")}</p>
                  : <ul className="space-y-1 text-xs">{reputation.map((row) => (
                      <li key={row.id} className="rounded-lg border border-border/60 p-2">
                        <span className="font-medium">{adminLabel(row.type)}</span> · {row.scoreChange > 0 ? "+" : ""}{row.scoreChange} · {row.userId ? <button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: row.userId })}>@{row.username ?? row.userId}</button> : `@${row.username ?? row.userId}`}
                        {row.reason ? <span className="block truncate text-muted-foreground">{row.reason}</span> : null}
                        <span className="block text-muted-foreground">{new Date(row.createdAt).toLocaleString()}</span>
                      </li>
                    ))}</ul>}
              </div>
            </div>
          )}
      </section>
      <AdminInspectDrawer target={inspectTarget} onClose={() => setInspectTarget(null)} onChanged={loadAll} token={token} toast={toast} currentUser={currentUser} />
    </div>
  );
}
