import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";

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
 * internal notes, country stats, behavior/reputation events and the
 * translation cache. Each panel loads independently and shows its own
 * error (permission failures included) instead of an empty state.
 */
export default function AdminInsights({ token, toast, currentUser }: AdminProps) {
  const fetchAdmin = useAdminFetch(token);
  const [grouped, setGrouped] = useState<{ high: ReportRow[]; medium: ReportRow[]; low: ReportRow[] } | null>(null);
  const [groupedError, setGroupedError] = useState<string | null>(null);
  const [country, setCountry] = useState<Array<{ country: string; count: number; pct: number }> | null>(null);
  const [countryError, setCountryError] = useState<string | null>(null);
  const [behavior, setBehavior] = useState<any[] | null>(null);
  const [reputation, setReputation] = useState<any[] | null>(null);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [cache, setCache] = useState<any[] | null>(null);
  const [cacheError, setCacheError] = useState<string | null>(null);
  const [reportedReviews, setReportedReviews] = useState<ReportedReviewRow[] | null>(null);
  const [reportedReviewsError, setReportedReviewsError] = useState<string | null>(null);
  const [reviewActingId, setReviewActingId] = useState<number | null>(null);

  const [noteTargetType, setNoteTargetType] = useState("user");
  const [noteTargetId, setNoteTargetId] = useState("");
  const [notes, setNotes] = useState<NoteRow[] | null>(null);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [newNote, setNewNote] = useState("");

  const loadAll = useCallback(() => {
    void fetchAdmin("/api/admin/reports/grouped")
      .then((data) => { setGrouped(data); setGroupedError(null); })
      .catch((err) => setGroupedError(err instanceof Error ? err.message : "Could not load grouped reports."));
    void fetchAdmin("/api/admin/country-stats")
      .then((data) => { setCountry(data.stats ?? []); setCountryError(null); })
      .catch((err) => setCountryError(err instanceof Error ? err.message : "Could not load country stats."));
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
      toast({ title: "Note added" });
      void loadNotes();
    } catch (err) {
      toast({ title: "Could not add note", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    }
  };

  const panel = "rounded-2xl border border-border bg-card p-4 space-y-3";
  const errorBox = (message: string) => (
    <div role="alert" className="space-y-2">
      <p className="text-sm text-destructive">{message}</p>
      <Button type="button" variant="outline" size="sm" onClick={loadAll}>Retry</Button>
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
      toast({ title: "Could not update review", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    } finally {
      setReviewActingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <section className={panel} aria-label="Reported workspace reviews">
        <h2 className="font-semibold">Reported workspace reviews</h2>
        <p className="text-xs text-muted-foreground">
          Reviews with pending reports, plus already-hidden ones. Hiding removes a review from profiles, aggregates and Trust; it is never deleted.
        </p>
        {reportedReviewsError ? errorBox(reportedReviewsError) : !reportedReviews
          ? <p className="text-sm text-muted-foreground">Loading…</p>
          : reportedReviews.length === 0
            ? <p className="text-sm text-muted-foreground">No reported or hidden reviews.</p>
            : <ul className="space-y-2">{reportedReviews.map((review) => (
                <li key={review.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border/60 p-3 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{review.stars}★ review</span>
                    <Badge variant={review.status === "hidden" ? "destructive" : "secondary"} className="ms-2">{review.status}</Badge>
                    {review.pendingReports > 0 && (
                      <Badge variant="outline" className="ms-1">{review.pendingReports} pending report{review.pendingReports === 1 ? "" : "s"}</Badge>
                    )}
                    <span className="block truncate text-muted-foreground">{review.body || "(no written review)"}</span>
                    <span className="block text-xs text-muted-foreground">
                      reviewer #{review.reviewerId} → reviewee #{review.revieweeId} · {review.transactionType} · {new Date(review.createdAt).toLocaleDateString()}
                      {review.hiddenReason ? ` · hidden: ${review.hiddenReason}` : ""}
                    </span>
                  </span>
                  {review.status === "hidden" ? (
                    <Button type="button" size="sm" variant="outline" disabled={reviewActingId === review.id}
                      onClick={() => void actOnReview(review, "unhide")}>Unhide</Button>
                  ) : (
                    <Button type="button" size="sm" variant="outline" className="text-destructive" disabled={reviewActingId === review.id}
                      onClick={() => void actOnReview(review, "hide")}>Hide</Button>
                  )}
                </li>
              ))}</ul>}
      </section>

      <section className={panel} aria-label="Grouped reports">
        <h2 className="font-semibold">Pending reports by priority</h2>
        {groupedError ? errorBox(groupedError) : !grouped ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <div className="grid gap-4 md:grid-cols-3">
            {(["high", "medium", "low"] as const).map((bucket) => (
              <div key={bucket}>
                <h3 className="mb-2 flex items-center gap-2 text-sm font-medium capitalize">
                  {bucket} <Badge variant={bucket === "high" ? "destructive" : "secondary"}>{grouped[bucket].length}</Badge>
                </h3>
                {grouped[bucket].length === 0
                  ? <p className="text-xs text-muted-foreground">None pending.</p>
                  : <ul className="space-y-2">{grouped[bucket].slice(0, 10).map((report) => (
                      <li key={report.id} className="rounded-lg border border-border/60 p-2 text-xs">
                        <span className="font-medium">{report.targetType} #{report.targetId}</span>
                        {report.category ? ` · ${report.category}` : ""}
                        <span className="block truncate text-muted-foreground">{report.reason}</span>
                        <span className="text-muted-foreground">by @{report.reporterUsername ?? "unknown"} · {new Date(report.createdAt).toLocaleDateString()}</span>
                      </li>
                    ))}</ul>}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className={panel} aria-label="Internal notes">
        <h2 className="font-semibold">Internal notes</h2>
        <p className="text-xs text-muted-foreground">Private staff notes on a user, post, comment, group or report. Never shown to members.</p>
        <div className="flex flex-wrap gap-2">
          <select value={noteTargetType} onChange={(e) => setNoteTargetType(e.target.value)} className="rounded-md border border-input bg-background px-3 py-2 text-sm" aria-label="Note target type">
            {["user", "post", "comment", "group", "report"].map((type) => <option key={type} value={type}>{type}</option>)}
          </select>
          <Input value={noteTargetId} onChange={(e) => setNoteTargetId(e.target.value)} placeholder="Target ID" inputMode="numeric" className="w-32" />
          <Button type="button" variant="outline" onClick={() => void loadNotes()}>Load notes</Button>
        </div>
        {notesError && <p role="alert" className="text-sm text-destructive">{notesError}</p>}
        {notes && (notes.length === 0
          ? <p className="text-sm text-muted-foreground">No notes on this target yet.</p>
          : <ul className="space-y-2">{notes.map((note) => (
              <li key={note.id} className="flex items-start justify-between gap-3 rounded-lg border border-border/60 p-3 text-sm">
                <span>
                  {note.note}
                  <span className="block text-xs text-muted-foreground">
                    {note.adminDisplayName || note.adminUsername || "Staff"} · {new Date(note.createdAt).toLocaleString()}
                  </span>
                </span>
                <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={async () => {
                  try {
                    await fetchAdmin(`/api/admin/notes/${note.id}`, { method: "DELETE" });
                    setNotes((prev) => prev?.filter((row) => row.id !== note.id) ?? prev);
                  } catch (err) {
                    toast({ title: "Could not delete note", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
                  }
                }}>Delete</Button>
              </li>
            ))}</ul>)}
        <Textarea value={newNote} onChange={(e) => setNewNote(e.target.value)} placeholder="Add an internal note…" rows={2} maxLength={4000} />
        <Button type="button" disabled={!newNote.trim() || !noteTargetId} onClick={() => void addNote()}>Add note</Button>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className={panel} aria-label="Country stats">
          <h2 className="font-semibold">Members by country</h2>
          {countryError ? errorBox(countryError) : !country ? <p className="text-sm text-muted-foreground">Loading…</p> : country.length === 0
            ? <p className="text-sm text-muted-foreground">No country data yet.</p>
            : <ul className="space-y-1 text-sm">{country.slice(0, 15).map((row) => (
                <li key={row.country} className="flex justify-between"><span>{row.country}</span><span className="text-muted-foreground">{row.count} · {row.pct}%</span></li>
              ))}</ul>}
        </section>

        <section className={panel} aria-label="Translation cache">
          <h2 className="font-semibold">Translation cache</h2>
          {cacheError ? errorBox(cacheError) : !cache ? <p className="text-sm text-muted-foreground">Loading…</p> : cache.length === 0
            ? <p className="text-sm text-muted-foreground">Cache is empty.</p>
            : <ul className="space-y-2 text-xs">{cache.map((row) => (
                <li key={row.id} className="flex items-start justify-between gap-2 rounded-lg border border-border/60 p-2">
                  <span className="min-w-0">
                    <span className="font-medium">{row.sourceLang} → {row.targetLang}</span> · {row.hitCount} hits
                    <span className="block truncate text-muted-foreground">{row.preview}</span>
                  </span>
                  {currentUser.role === "super_admin" && (
                    <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={async () => {
                      try {
                        await fetchAdmin(`/api/admin/translation-cache?id=${row.id}`, { method: "DELETE" });
                        setCache((prev) => prev?.filter((entry) => entry.id !== row.id) ?? prev);
                      } catch (err) {
                        toast({ title: "Could not invalidate entry", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
                      }
                    }}>Invalidate</Button>
                  )}
                </li>
              ))}</ul>}
        </section>
      </div>

      <section className={panel} aria-label="Behavior and reputation events">
        <h2 className="font-semibold">Recent behavior &amp; reputation events</h2>
        {eventsError ? errorBox(eventsError) : !behavior || !reputation
          ? <p className="text-sm text-muted-foreground">Loading…</p>
          : (
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <h3 className="mb-2 text-sm font-medium">Behavior</h3>
                {behavior.length === 0 ? <p className="text-xs text-muted-foreground">No events recorded.</p>
                  : <ul className="space-y-1 text-xs">{behavior.map((row) => (
                      <li key={row.id} className="rounded-lg border border-border/60 p-2">
                        <span className="font-medium">{row.eventType}</span> · {row.severity} · @{row.username ?? row.userId}
                        <span className="block text-muted-foreground">{new Date(row.createdAt).toLocaleString()}</span>
                      </li>
                    ))}</ul>}
              </div>
              <div>
                <h3 className="mb-2 text-sm font-medium">Reputation</h3>
                {reputation.length === 0 ? <p className="text-xs text-muted-foreground">No events recorded.</p>
                  : <ul className="space-y-1 text-xs">{reputation.map((row) => (
                      <li key={row.id} className="rounded-lg border border-border/60 p-2">
                        <span className="font-medium">{row.type}</span> · {row.scoreChange > 0 ? "+" : ""}{row.scoreChange} · @{row.username ?? row.userId}
                        {row.reason ? <span className="block truncate text-muted-foreground">{row.reason}</span> : null}
                        <span className="block text-muted-foreground">{new Date(row.createdAt).toLocaleString()}</span>
                      </li>
                    ))}</ul>}
              </div>
            </div>
          )}
      </section>
    </div>
  );
}
