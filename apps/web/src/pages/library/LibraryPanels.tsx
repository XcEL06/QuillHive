import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import {
  Bookmark, BookOpen, Check, Clock3, Flag, Loader2, Pencil, RefreshCw,
  ShieldCheck, Trash2, X,
} from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { AiBadge, resolveIsAi } from "@/components/trust/AiBadge";
import { useToast } from "@/hooks/use-toast";
import { apiFetch } from "@/lib/api";
import { useI18n, useT } from "@/lib/i18n";
import { getInitials } from "@/lib/utils";

/**
 * Library "My Saves", "My Entries" and the admin approval queue.
 *
 * Endpoint contract (backend landing concurrently; every call degrades to a
 * graceful empty/error state when its endpoint is absent):
 *   GET    /api/library/my/saved            -> { saves: [...] }   (existing)
 *   GET    /api/library/my/entries          -> { entries: [...] } (existing)
 *   PATCH  /api/library/:id                 -> own-entry edit (PUT fallback)
 *   DELETE /api/library/:id                 -> delete own entry   (existing)
 *   GET    /api/library/admin/queue         -> { entries|queue|items, total }
 *          fallbacks: /api/library/admin/pending, /api/admin/library/queue
 *   POST   /api/library/admin/:id/approve   -> approve
 *   POST   /api/library/admin/:id/reject    -> reject { reason? }
 *          both fall back to the existing PATCH /api/library/:id/admin
 *          { isApproved } moderation endpoint.
 *   PATCH  /api/library/admin/:id           -> admin edit (PATCH /:id fallback)
 *   POST   /api/library/:id/report          -> report { reason, details }
 *          fallback: POST /api/support/report (targetType "other")
 *
 * Entry status is read defensively: status / approvalStatus /
 * moderationStatus ("pending" | "approved" | "rejected" | ...), else the
 * legacy isApproved boolean (true = approved, false = pending review).
 */

export type LibraryEntryStatus = "pending" | "approved" | "rejected" | "hidden" | "unknown";

export interface LibraryEntryRow {
  id: number;
  slug?: string;
  title: string;
  summary?: string;
  body?: string | null;
  category?: string;
  contentType?: string;
  thumbnailUrl?: string | null;
  tags?: string[];
  license?: string;
  isPublic?: boolean;
  isApproved?: boolean;
  isFeatured?: boolean;
  status?: string;
  approvalStatus?: string;
  moderationStatus?: string;
  rejectionReason?: string | null;
  reviewNote?: string | null;
  moderationReason?: string | null;
  author?: { username?: string; displayName?: string; avatarUrl?: string | null; isAi?: boolean } | null;
  viewCount?: number;
  saveCount?: number;
  createdAt?: string;
  publishedAt?: string;
  authorId?: number;
  authorUsername?: string;
  authorDisplayName?: string;
  authorAvatarUrl?: string | null;
  authorIsAi?: boolean;
}

interface SavedRow {
  entryId: number;
  slug: string;
  title: string;
  summary?: string;
  thumbnailUrl?: string | null;
  category?: string;
  contentType?: string;
  savedAt?: string;
  [key: string]: unknown;
}

export function libraryEntryStatus(entry: Partial<LibraryEntryRow> | null | undefined): LibraryEntryStatus {
  if (!entry) return "unknown";
  const raw = String(entry.status ?? entry.approvalStatus ?? entry.moderationStatus ?? "").toLowerCase();
  if (["pending", "pending_approval", "in_review", "under_review", "awaiting_review"].includes(raw)) return "pending";
  if (["approved", "published", "live", "accepted"].includes(raw)) return "approved";
  if (["rejected", "declined", "denied", "removed"].includes(raw)) return "rejected";
  if (raw === "hidden") return "hidden";
  if (entry.isApproved === true) return "approved";
  if (entry.isApproved === false) return "pending";
  return "unknown";
}

/** Normalise the list shapes the API may return: [], {entries}, {queue}, … */
export function asEntryList<T>(payload: unknown, keys: string[]): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(record[key])) return record[key] as T[];
    }
  }
  return [];
}

export function isLibraryAdmin(role: string | null | undefined): boolean {
  return role === "admin" || role === "super_admin";
}

async function fetchJson(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: any }> {
  try {
    const res = await apiFetch(path, init);
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

function errorText(result: { status: number; data: any }, fallback: string): string {
  const message = result.data?.error ?? result.data?.message;
  if (typeof message === "string" && message) return message;
  return result.status ? `${fallback} (${result.status})` : fallback;
}

export function EntryStatusBadge({ entry }: { entry: Partial<LibraryEntryRow> }) {
  const t = useT();
  const status = libraryEntryStatus(entry);
  if (status === "pending") {
    return (
      <Badge className="gap-1 border border-amber-500/30 bg-amber-500/15 text-[11px] text-amber-700 dark:text-amber-300">
        <Clock3 className="h-3 w-3" aria-hidden="true" />
        {t("library.statusPending", "Pending approval")}
      </Badge>
    );
  }
  if (status === "rejected") {
    return (
      <Badge className="gap-1 border border-destructive/30 bg-destructive/10 text-[11px] text-destructive">
        <X className="h-3 w-3" aria-hidden="true" />
        {t("library.statusRejected", "Not approved")}
      </Badge>
    );
  }
  if (status === "hidden") {
    return (
      <Badge className="gap-1 border border-amber-500/30 bg-amber-500/15 text-[11px] text-amber-700 dark:text-amber-300">
        <X className="h-3 w-3" aria-hidden="true" />
        {t("library.statusHidden", "Hidden by admin")}
      </Badge>
    );
  }
  if (status === "approved") {
    return (
      <Badge className="gap-1 border border-emerald-500/30 bg-emerald-500/10 text-[11px] text-emerald-700 dark:text-emerald-300">
        <Check className="h-3 w-3" aria-hidden="true" />
        {t("library.statusApproved", "Approved")}
      </Badge>
    );
  }
  return null;
}

function PanelState({
  kind, message, onRetry,
}: {
  kind: "loading" | "empty" | "error";
  message: string;
  onRetry?: () => void;
}) {
  const t = useT();
  if (kind === "loading") {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-busy="true" aria-label={message}>
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-28 rounded-2xl" />
        ))}
      </div>
    );
  }
  return (
    <div
      role={kind === "error" ? "alert" : undefined}
      className="rounded-2xl border border-dashed border-border px-4 py-12 text-center"
    >
      <BookOpen className="mx-auto mb-3 h-10 w-10 text-muted-foreground/40" aria-hidden="true" />
      <p className="text-sm text-muted-foreground">{message}</p>
      {onRetry && (
        <Button type="button" variant="outline" size="sm" className="mt-4 min-h-11 gap-1.5" onClick={onRetry}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          {t("common.retry", "Retry")}
        </Button>
      )}
    </div>
  );
}

type LoadState<T> =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; rows: T[] };

/* ── My Saves ─────────────────────────────────────────────────────────── */

export function MyLibrarySaves() {
  const t = useT();
  const { toast } = useToast();
  const [state, setState] = useState<LoadState<SavedRow>>({ kind: "loading" });
  const [removingId, setRemovingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setState({ kind: "loading" });
    const result = await fetchJson("/api/library/my/saved");
    if (!result.ok) {
      setState({ kind: "error", message: errorText(result, t("library.savesLoadFailed", "Could not load your saved entries.")) });
      return;
    }
    setState({ kind: "ready", rows: asEntryList<SavedRow>(result.data, ["saves", "entries", "items"]) });
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  async function removeSave(row: SavedRow) {
    setRemovingId(row.entryId);
    // The save endpoint toggles; calling it on a saved entry unsaves it.
    const result = await fetchJson(`/api/library/${row.entryId}/save`, { method: "POST" });
    setRemovingId(null);
    if (result.ok && result.data?.saved === false) {
      setState((prev) => prev.kind === "ready"
        ? { kind: "ready", rows: prev.rows.filter((r) => r.entryId !== row.entryId) }
        : prev);
      toast({ title: t("library.removedFromSaves", "Removed from saves") });
    } else if (result.ok) {
      void load();
    } else {
      toast({ title: errorText(result, t("library.saveFailed", "Could not update your saves.")), variant: "destructive" });
    }
  }

  if (state.kind === "loading") return <PanelState kind="loading" message={t("common.loading", "Loading…")} />;
  if (state.kind === "error") return <PanelState kind="error" message={state.message} onRetry={() => void load()} />;
  if (state.rows.length === 0) {
    return (
      <PanelState
        kind="empty"
        message={t("library.noSaves", "You have not saved any Library entries yet. Tap Save on an entry and it will appear here.")}
      />
    );
  }
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {state.rows.map((row) => (
        <li key={row.entryId} className="flex gap-3 rounded-2xl border border-border bg-card p-3">
          {row.thumbnailUrl ? (
            <img src={row.thumbnailUrl} alt="" className="h-16 w-16 shrink-0 rounded-xl object-cover" />
          ) : (
            <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl bg-primary/10">
              <Bookmark className="h-5 w-5 text-primary" aria-hidden="true" />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <Link href={`/library/${row.slug}`} className="line-clamp-2 text-sm font-semibold hover:text-primary hover:underline">
              {row.title}
            </Link>
            {row.summary && <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{row.summary}</p>}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-1 min-h-11 px-2 text-xs text-muted-foreground"
              disabled={removingId === row.entryId}
              onClick={() => void removeSave(row)}
              aria-label={`${t("library.removeSave", "Remove from saves")}: ${row.title}`}
            >
              {removingId === row.entryId
                ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                : <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />}
              {t("library.removeSave", "Remove from saves")}
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

/* ── Shared edit dialog (own entry + admin edit) ──────────────────────── */

function EntryEditDialog({
  entry, admin, onClose, onSaved,
}: {
  entry: LibraryEntryRow | null;
  admin?: boolean;
  onClose: () => void;
  onSaved: (updated: Partial<LibraryEntryRow>) => void;
}) {
  const t = useT();
  const { toast } = useToast();
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (entry) {
      setTitle(entry.title ?? "");
      setSummary(entry.summary ?? "");
      setBody(typeof entry.body === "string" ? entry.body : "");
    }
  }, [entry]);

  async function save() {
    if (!entry || saving) return;
    if (title.trim().length < 3 || summary.trim().length < 10) {
      toast({
        title: t("library.editValidation", "Title needs 3+ characters and summary 10+."),
        variant: "destructive",
      });
      return;
    }
    setSaving(true);
    const payload = { title: title.trim(), summary: summary.trim(), body: body.trim() || undefined };
    const attempts: Array<{ path: string; method: string }> = admin
      ? [
          { path: `/api/library/admin/${entry.id}`, method: "PATCH" },
          { path: `/api/library/${entry.id}`, method: "PATCH" },
        ]
      : [
          { path: `/api/library/${entry.id}`, method: "PATCH" },
          { path: `/api/library/${entry.id}`, method: "PUT" },
        ];
    let last: { ok: boolean; status: number; data: any } = { ok: false, status: 0, data: null };
    for (const attempt of attempts) {
      last = await fetchJson(attempt.path, {
        method: attempt.method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (last.ok) break;
      // Only fall through to the next shape when the endpoint is absent.
      if (![404, 405, 501].includes(last.status)) break;
    }
    setSaving(false);
    if (last.ok) {
      const updated = (last.data?.entry ?? last.data ?? {}) as Partial<LibraryEntryRow>;
      onSaved({ ...payload, ...updated, id: entry.id });
      toast({
        title: admin
          ? t("library.adminEditSaved", "Entry updated.")
          : t("library.editSaved", "Entry updated. Edits may need re-approval before they are public."),
      });
      onClose();
    } else {
      toast({ title: errorText(last, t("library.editFailed", "Could not save your changes.")), variant: "destructive" });
    }
  }

  return (
    <Dialog open={!!entry} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto rounded-2xl sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {admin ? t("library.adminEditTitle", "Edit entry (admin)") : t("library.editTitle", "Edit your entry")}
          </DialogTitle>
          <DialogDescription>
            {t("library.editHint", "Changes to an approved entry may go back through review before they are public.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="library-edit-title">{t("library.fieldTitle", "Title")}</Label>
            <Input id="library-edit-title" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="library-edit-summary">{t("library.fieldSummary", "Summary")}</Label>
            <Textarea id="library-edit-summary" maxLength={400} rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="library-edit-body">{t("library.fieldBody", "Body")}</Label>
            <Textarea id="library-edit-body" rows={6} value={body} onChange={(e) => setBody(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>
            {t("common.cancel", "Cancel")}
          </Button>
          <Button type="button" className="min-h-11" disabled={saving} onClick={() => void save()}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {t("common.save", "Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ── My Entries ───────────────────────────────────────────────────────── */

export function MyLibraryEntries() {
  const t = useT();
  const { toast } = useToast();
  const [state, setState] = useState<LoadState<LibraryEntryRow>>({ kind: "loading" });
  const [editing, setEditing] = useState<LibraryEntryRow | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setState({ kind: "loading" });
    const result = await fetchJson("/api/library/my/entries");
    if (!result.ok) {
      setState({ kind: "error", message: errorText(result, t("library.myEntriesLoadFailed", "Could not load your entries.")) });
      return;
    }
    setState({ kind: "ready", rows: asEntryList<LibraryEntryRow>(result.data, ["entries", "items"]) });
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  async function remove(entry: LibraryEntryRow) {
    if (!window.confirm(t("library.deleteConfirm", "Permanently delete this Library entry?"))) return;
    setDeletingId(entry.id);
    const result = await fetchJson(`/api/library/${entry.id}`, { method: "DELETE" });
    setDeletingId(null);
    if (result.ok) {
      setState((prev) => prev.kind === "ready"
        ? { kind: "ready", rows: prev.rows.filter((r) => r.id !== entry.id) }
        : prev);
      toast({ title: t("library.deleted", "Entry deleted.") });
    } else {
      toast({ title: errorText(result, t("library.deleteFailed", "Could not delete this entry.")), variant: "destructive" });
    }
  }

  if (state.kind === "loading") return <PanelState kind="loading" message={t("common.loading", "Loading…")} />;
  if (state.kind === "error") return <PanelState kind="error" message={state.message} onRetry={() => void load()} />;
  if (state.rows.length === 0) {
    return (
      <div className="space-y-4">
        <PanelState kind="empty" message={t("library.noMyEntries", "You have not submitted any Library entries yet.")} />
        <div className="text-center">
          <Button asChild className="min-h-11">
            <Link href="/library/new">{t("library.addEntry", "Add to Library")}</Link>
          </Button>
        </div>
      </div>
    );
  }
  return (
    <>
      <ul className="space-y-3">
        {state.rows.map((entry) => {
          const status = libraryEntryStatus(entry);
          const note = entry.moderationReason ?? entry.rejectionReason ?? entry.reviewNote;
          return (
            <li key={entry.id} className="rounded-2xl border border-border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  {status === "approved" && entry.slug ? (
                    <Link href={`/library/${entry.slug}`} className="font-semibold hover:text-primary hover:underline">
                      {entry.title}
                    </Link>
                  ) : (
                    <p className="font-semibold">{entry.title}</p>
                  )}
                  {entry.summary && <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{entry.summary}</p>}
                </div>
                <EntryStatusBadge entry={entry} />
              </div>
              {status === "pending" && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {t("library.pendingHint", "Waiting for review. It is not public yet, we will notify you when a decision is made.")}
                </p>
              )}
              {(status === "rejected" || status === "hidden") && note && (
                <p className="mt-2 text-xs text-destructive">{note}</p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  type="button" variant="outline" size="sm" className="min-h-11 gap-1.5"
                  onClick={() => setEditing(entry)}
                  aria-label={`${t("common.edit", "Edit")}: ${entry.title}`}
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  {t("common.edit", "Edit")}
                </Button>
                <Button
                  type="button" variant="ghost" size="sm"
                  className="min-h-11 gap-1.5 text-destructive hover:text-destructive"
                  disabled={deletingId === entry.id}
                  onClick={() => void remove(entry)}
                  aria-label={`${t("common.delete", "Delete")}: ${entry.title}`}
                >
                  {deletingId === entry.id
                    ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                  {t("common.delete", "Delete")}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      <EntryEditDialog
        entry={editing}
        onClose={() => setEditing(null)}
        onSaved={(updated) => {
          setState((prev) => prev.kind === "ready"
            ? { kind: "ready", rows: prev.rows.map((r) => (r.id === updated.id ? { ...r, ...updated } : r)) }
            : prev);
          // The server may have sent the edit back to review; refetch truth.
          void load();
        }}
      />
    </>
  );
}

/* ── Admin approval queue ─────────────────────────────────────────────── */

const QUEUE_PATHS = [
  "/api/library/admin/queue",
  "/api/library/admin/pending",
  "/api/admin/library/queue",
];

export function useLibraryQueueCount(enabled: boolean): number | null {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    (async () => {
      for (const path of QUEUE_PATHS) {
        const result = await fetchJson(path);
        if (cancelled) return;
        if (result.ok) {
          const rows = asEntryList<LibraryEntryRow>(result.data, ["entries", "queue", "items", "pending"]);
          const total = typeof result.data?.total === "number" ? result.data.total : rows.length;
          setCount(total);
          return;
        }
        if (![404, 405, 501].includes(result.status)) return;
      }
    })();
    return () => { cancelled = true; };
  }, [enabled]);
  return count;
}

export function LibraryAdminQueue({ onCountChange }: { onCountChange?: (count: number) => void }) {
  const t = useT();
  const { toast } = useToast();
  const [state, setState] = useState<LoadState<LibraryEntryRow>>({ kind: "loading" });
  const [actingId, setActingId] = useState<number | null>(null);
  const [editing, setEditing] = useState<LibraryEntryRow | null>(null);
  const [rejecting, setRejecting] = useState<LibraryEntryRow | null>(null);
  const [rejectReason, setRejectReason] = useState("");

  const load = useCallback(async () => {
    setState({ kind: "loading" });
    let last: { ok: boolean; status: number; data: any } = { ok: false, status: 0, data: null };
    for (const path of QUEUE_PATHS) {
      last = await fetchJson(path);
      if (last.ok) {
        const rows = asEntryList<LibraryEntryRow>(last.data, ["entries", "queue", "items", "pending"]);
        setState({ kind: "ready", rows });
        onCountChange?.(typeof last.data?.total === "number" ? last.data.total : rows.length);
        return;
      }
      if (![404, 405, 501].includes(last.status)) break;
    }
    setState({
      kind: "error",
      message: [404, 405, 501].includes(last.status)
        ? t("library.queueUnavailable", "The review queue is not available yet. Pending submissions will appear here once it is.")
        : errorText(last, t("library.queueLoadFailed", "Could not load the review queue.")),
    });
  }, [onCountChange, t]);

  useEffect(() => { void load(); }, [load]);

  async function decide(entry: LibraryEntryRow, decision: "approve" | "reject", reason?: string) {
    setActingId(entry.id);
    let result = await fetchJson(`/api/library/admin/${entry.id}/${decision}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(decision === "reject" && reason ? { reason } : {}),
    });
    if (!result.ok && [404, 405, 501].includes(result.status)) {
      // Existing moderation endpoint.
      result = await fetchJson(`/api/library/${entry.id}/admin`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isApproved: decision === "approve" }),
      });
    }
    setActingId(null);
    if (result.ok) {
      setState((prev) => {
        if (prev.kind !== "ready") return prev;
        const rows = prev.rows.filter((r) => r.id !== entry.id);
        onCountChange?.(rows.length);
        return { kind: "ready", rows };
      });
      toast({
        title: decision === "approve"
          ? t("library.approvedToast", "Entry approved and now public.")
          : t("library.rejectedToast", "Entry rejected. The submitter has been notified."),
      });
    } else {
      toast({ title: errorText(result, t("library.decideFailed", "Could not save that decision.")), variant: "destructive" });
    }
  }

  if (state.kind === "loading") return <PanelState kind="loading" message={t("common.loading", "Loading…")} />;
  if (state.kind === "error") return <PanelState kind="error" message={state.message} onRetry={() => void load()} />;
  if (state.rows.length === 0) {
    return (
      <PanelState
        kind="empty"
        message={t("library.queueEmpty", "Nothing waiting for review. New submissions will appear here.")}
      />
    );
  }
  return (
    <>
      <p className="mb-3 flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
        {t("library.queueCount", "{{count}} submission(s) waiting for review", { count: state.rows.length })}
      </p>
      <ul className="space-y-3">
        {state.rows.map((entry) => (
          <li key={entry.id} className="rounded-2xl border border-border bg-card p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{entry.title}</p>
                {entry.summary && <p className="mt-0.5 line-clamp-3 text-sm text-muted-foreground">{entry.summary}</p>}
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {(entry.author?.displayName || entry.author?.username || entry.authorDisplayName || entry.authorUsername) && (
                    <span className="inline-flex items-center gap-1.5">
                      <Avatar className="h-5 w-5">
                        {(entry.author?.avatarUrl || entry.authorAvatarUrl) && (
                          <AvatarImage src={(entry.author?.avatarUrl || entry.authorAvatarUrl) as string} alt="" />
                        )}
                        <AvatarFallback className="text-[8px]">
                          {getInitials(entry.author?.displayName || entry.authorDisplayName || entry.author?.username || entry.authorUsername || "?")}
                        </AvatarFallback>
                      </Avatar>
                      {entry.author?.displayName || entry.authorDisplayName || entry.author?.username || entry.authorUsername}
                      <AiBadge isAi={resolveIsAi(entry, entry.author)} />
                    </span>
                  )}
                  {entry.category && <Badge variant="secondary" className="text-[10px]">{entry.category}</Badge>}
                  {entry.contentType && <Badge variant="outline" className="text-[10px]">{entry.contentType}</Badge>}
                </div>
              </div>
              <EntryStatusBadge entry={entry} />
            </div>
            {typeof entry.body === "string" && entry.body.trim() && (
              <details className="mt-3">
                <summary className="min-h-11 cursor-pointer py-2 text-xs font-medium text-primary">
                  {t("library.previewBody", "Preview submitted content")}
                </summary>
                <p className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-xl bg-muted/40 p-3 text-sm">
                  {entry.body.replace(/<[^>]*>/g, " ").slice(0, 4000)}
                </p>
              </details>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                type="button" size="sm" className="min-h-11 gap-1.5"
                disabled={actingId === entry.id}
                onClick={() => void decide(entry, "approve")}
                aria-label={`${t("library.approve", "Approve")}: ${entry.title}`}
              >
                {actingId === entry.id
                  ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  : <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                {t("library.approve", "Approve")}
              </Button>
              <Button
                type="button" variant="outline" size="sm" className="min-h-11 gap-1.5"
                disabled={actingId === entry.id}
                onClick={() => setEditing(entry)}
                aria-label={`${t("common.edit", "Edit")}: ${entry.title}`}
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                {t("common.edit", "Edit")}
              </Button>
              <Button
                type="button" variant="outline" size="sm"
                className="min-h-11 gap-1.5 text-destructive hover:text-destructive"
                disabled={actingId === entry.id}
                onClick={() => { setRejecting(entry); setRejectReason(""); }}
                aria-label={`${t("library.reject", "Reject")}: ${entry.title}`}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                {t("library.reject", "Reject")}
              </Button>
            </div>
          </li>
        ))}
      </ul>

      <EntryEditDialog
        entry={editing}
        admin
        onClose={() => setEditing(null)}
        onSaved={(updated) => {
          setState((prev) => prev.kind === "ready"
            ? { kind: "ready", rows: prev.rows.map((r) => (r.id === updated.id ? { ...r, ...updated } : r)) }
            : prev);
        }}
      />

      <Dialog open={!!rejecting} onOpenChange={(open) => { if (!open) setRejecting(null); }}>
        <DialogContent className="rounded-2xl sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("library.rejectTitle", "Reject this submission?")}</DialogTitle>
            <DialogDescription>
              {t("library.rejectHint", "The submitter is notified. Add a short reason so they know what to fix.")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="library-reject-reason">{t("library.rejectReason", "Reason (optional)")}</Label>
            <Textarea
              id="library-reject-reason" rows={3} maxLength={500}
              value={rejectReason} onChange={(e) => setRejectReason(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setRejecting(null)}>
              {t("common.cancel", "Cancel")}
            </Button>
            <Button
              type="button" variant="destructive" className="min-h-11"
              disabled={!!rejecting && actingId === rejecting.id}
              onClick={() => {
                if (!rejecting) return;
                const entry = rejecting;
                setRejecting(null);
                void decide(entry, "reject", rejectReason.trim() || undefined);
              }}
            >
              {t("library.reject", "Reject")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ── Report an entry ──────────────────────────────────────────────────── */

const REPORT_REASONS = [
  { value: "spam", get label() { return useI18n.getState().t("ui.spam", "Spam"); } },
  { value: "copyright", get label() { return useI18n.getState().t("ui.copyrightPlagiarism", "Copyright / plagiarism"); } },
  { value: "misinformation", get label() { return useI18n.getState().t("ui.misinformation", "Misinformation"); } },
  { value: "harassment", get label() { return useI18n.getState().t("ui.harassment", "Harassment"); } },
  { value: "other", get label() { return useI18n.getState().t("profile.otherIdentity", "Other"); } },
];

export function ReportLibraryEntryButton({ entryId, entryTitle }: { entryId: number; entryTitle?: string }) {
  const t = useT();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("spam");
  const [details, setDetails] = useState("");
  const [sending, setSending] = useState(false);

  async function submit() {
    setSending(true);
    let result = await fetchJson(`/api/library/${entryId}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // The API stores a single reason string; fold the details into it.
      body: JSON.stringify({
        reason: details.trim() ? `${reason}: ${details.trim()}`.slice(0, 500) : reason,
        details: details.trim() || undefined,
      }),
    });
    if (!result.ok && [404, 405, 501].includes(result.status)) {
      result = await fetchJson("/api/support/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetType: "other",
          targetId: entryId,
          reason,
          category: reason,
          details: t("ui.libraryEntry", "Library entry #{{v1}}{{v2}}: {{v3}}", { v1: entryId, v2: entryTitle ? ` "${entryTitle}"` : "", v3: details.trim() || reason }),
        }),
      });
    }
    setSending(false);
    if (result.ok) {
      setOpen(false);
      setDetails("");
      toast({ title: t("library.reportSent", "Report submitted. Thanks, our team will review it.") });
    } else {
      toast({
        title: errorText(result, t("library.reportFailed", "Could not submit your report.")),
        variant: "destructive",
      });
    }
  }

  return (
    <>
      <Button
        type="button" variant="outline" size="sm" className="min-h-11 gap-1.5"
        onClick={() => setOpen(true)}
        aria-label={t("library.reportEntry", "Report this entry")}
      >
        <Flag className="h-3.5 w-3.5" aria-hidden="true" />
        {t("library.report", "Report")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="rounded-2xl sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("library.reportEntry", "Report this entry")}</DialogTitle>
            <DialogDescription>
              {t("library.reportHint", "Choose a reason and add context if helpful.")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="library-report-reason">{t("library.reportReason", "Reason")}</Label>
              <select
                id="library-report-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              >
                {REPORT_REASONS.map((item) => (
                  <option key={item.value} value={item.value}>{item.label}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="library-report-details">{t("library.reportDetails", "Details (optional)")}</Label>
              <Textarea
                id="library-report-details" rows={4} maxLength={2000}
                value={details} onChange={(e) => setDetails(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setOpen(false)}>
              {t("common.cancel", "Cancel")}
            </Button>
            <Button type="button" className="min-h-11" disabled={sending} onClick={() => void submit()}>
              {sending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {t("library.sendReport", "Send report")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}


/* ── Admin reports queue ──────────────────────────────────────────────── */

interface LibraryReportRow {
  report: {
    id: number;
    targetId: number;
    reason: string;
    category?: string | null;
    status: string;
    createdAt: string;
  };
  entryTitle?: string | null;
  entrySlug?: string | null;
  reporterUsername?: string | null;
}

/**
 * Pending reports against Library entries (GET /api/library/admin/reports).
 * Dismiss keeps the entry public; Hide soft-hides it (evidence kept)
 * and notifies the author, both via PATCH .../admin/reports/:id.
 */
export function LibraryAdminReports() {
  const t = useT();
  const { toast } = useToast();
  const [state, setState] = useState<LoadState<LibraryReportRow>>({ kind: "loading" });
  const [actingId, setActingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setState({ kind: "loading" });
    const result = await fetchJson("/api/library/admin/reports?status=pending&limit=50");
    if (!result.ok) {
      setState({ kind: "error", message: errorText(result, t("library.reportsLoadFailed", "Could not load entry reports.")) });
      return;
    }
    setState({ kind: "ready", rows: asEntryList<LibraryReportRow>(result.data, ["reports", "items"]) });
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  async function act(row: LibraryReportRow, action: "dismiss" | "hide") {
    if (action === "hide" && !window.confirm(
      t("library.reportHideConfirm", "Hide this entry? It leaves the public Library until an admin approves it again."),
    )) return;
    setActingId(row.report.id);
    const result = await fetchJson(`/api/library/admin/reports/${row.report.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    setActingId(null);
    if (result.ok) {
      setState((prev) => prev.kind === "ready"
        ? { kind: "ready", rows: prev.rows.filter((r) => r.report.id !== row.report.id) }
        : prev);
      toast({
        title: action === "hide"
          ? t("library.reportHiddenToast", "Entry hidden and the author notified.")
          : t("library.reportDismissedToast", "Report dismissed. The entry stays public."),
      });
    } else {
      toast({ title: errorText(result, t("library.reportActFailed", "Could not update that report.")), variant: "destructive" });
    }
  }

  return (
    <section aria-labelledby="library-reports-heading" className="mt-8">
      <h2 id="library-reports-heading" className="mb-3 flex items-center gap-2 text-base font-semibold">
        <Flag className="h-4 w-4 text-primary" aria-hidden="true" />
        {t("library.reportsTitle", "Reported entries")}
        {state.kind === "ready" && state.rows.length > 0 && (
          <Badge variant="secondary">{state.rows.length}</Badge>
        )}
      </h2>
      {state.kind === "loading" ? (
        <PanelState kind="loading" message={t("common.loading", "Loading…")} />
      ) : state.kind === "error" ? (
        <PanelState kind="error" message={state.message} onRetry={() => void load()} />
      ) : state.rows.length === 0 ? (
        <PanelState kind="empty" message={t("library.reportsEmpty", "No pending reports. Reported entries will appear here.")} />
      ) : (
        <ul className="space-y-3">
          {state.rows.map((row) => (
            <li key={row.report.id} className="rounded-2xl border border-border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  {row.entrySlug ? (
                    <Link href={`/library/${row.entrySlug}`} className="font-semibold hover:text-primary hover:underline">
                      {row.entryTitle ?? `#${row.report.targetId}`}
                    </Link>
                  ) : (
                    <p className="font-semibold">{row.entryTitle ?? `#${row.report.targetId}`}</p>
                  )}
                  <p className="mt-0.5 text-sm text-muted-foreground">{row.report.reason}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {row.reporterUsername ? `@${row.reporterUsername} · ` : ""}
                    {new Date(row.report.createdAt).toLocaleString()}
                  </p>
                </div>
                {row.report.category && <Badge variant="outline" className="text-[10px]">{row.report.category}</Badge>}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  type="button" variant="outline" size="sm" className="min-h-11 gap-1.5"
                  disabled={actingId === row.report.id}
                  onClick={() => void act(row, "dismiss")}
                  aria-label={`${t("library.reportDismiss", "Dismiss report")}: ${row.entryTitle ?? row.report.targetId}`}
                >
                  {actingId === row.report.id
                    ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    : <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                  {t("library.reportDismiss", "Dismiss")}
                </Button>
                <Button
                  type="button" variant="outline" size="sm"
                  className="min-h-11 gap-1.5 text-destructive hover:text-destructive"
                  disabled={actingId === row.report.id}
                  onClick={() => void act(row, "hide")}
                  aria-label={`${t("library.reportHide", "Hide entry")}: ${row.entryTitle ?? row.report.targetId}`}
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  {t("library.reportHide", "Hide entry")}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
