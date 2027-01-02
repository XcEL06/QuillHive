import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import {
  Check, Eye, EyeOff, Flag, Link2, Loader2, Lock, RefreshCw, ShieldCheck, Trash2, X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { AiBadge, resolveIsAi } from "@/components/trust/AiBadge";
import { useToast } from "@/hooks/use-toast";
import { apiFetch } from "@/lib/api";
import { useI18n, useT } from "@/lib/i18n";
import { useAuthStore } from "@/store/auth";

/**
 * Chain reporting, admin hide/delete, and private-chain invites.
 *
 * Endpoint contract (backend landing concurrently; degrades gracefully):
 *   POST   /api/chains/:id/report        { reason, details }
 *          fallback: POST /api/support/report (targetType "other")
 *   POST   /api/chains/admin/:id/hide | /unhide                (admin)
 *          fallbacks: POST /api/chains/:id/hide { hidden },
 *                     PATCH /api/chains/:id/admin { isHidden }
 *   DELETE /api/chains/:id               (existing creator delete;
 *                                         admin delete assumed same route)
 *   GET    /api/chains/mine              -> { invited: [{ id: chainId,
 *          title, isPublic, inviteStatus: "invited" | "accepted" }] }
 *          fallback: GET /api/chains/invites/mine
 *   POST   /api/chains/:chainId/invites/accept | /decline
 * Invite rows are read defensively (id/inviteId, chainId, chain{...},
 * chainTitle, inviter{...}/inviterName, status, isPublic).
 */

export interface ChainInvite {
  id?: number;
  inviteId?: number;
  chainId?: number;
  chainTitle?: string;
  title?: string;
  status?: string;
  inviteStatus?: string;
  isPublic?: boolean;
  inviterName?: string;
  inviterUsername?: string;
  inviterIsAi?: boolean;
  inviter?: { displayName?: string; username?: string; isAi?: boolean } | null;
  chain?: {
    id: number;
    title?: string;
    isPublic?: boolean;
    creatorName?: string;
    creatorUsername?: string;
    creatorIsAi?: boolean;
  } | null;
  [key: string]: unknown;
}

export function asInviteList(payload: unknown): ChainInvite[] {
  if (Array.isArray(payload)) return payload as ChainInvite[];
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    for (const key of ["invited", "invites", "items", "results"]) {
      if (Array.isArray(record[key])) {
        // /chains/mine rows carry the chain id as `id` and the invite
        // state as `inviteStatus`; normalise to chainId/status.
        return (record[key] as ChainInvite[]).map((row) => ({
          ...row,
          chainId: row.chainId ?? row.chain?.id ?? (key === "invited" ? row.id : undefined),
          status: row.status ?? row.inviteStatus,
        }));
      }
    }
  }
  return [];
}

export function inviteStatus(invite: ChainInvite): string {
  return String(invite.status ?? invite.inviteStatus ?? "").toLowerCase();
}

async function fetchMyInvites(): Promise<{ ok: boolean; status: number; data: any }> {
  let result = await fetchJson("/api/chains/mine");
  if (!result.ok && ABSENT.includes(result.status)) {
    result = await fetchJson("/api/chains/invites/mine");
  }
  return result;
}

export function inviteChainId(invite: ChainInvite): number | null {
  const id = invite.chainId ?? invite.chain?.id;
  return typeof id === "number" && id > 0 ? id : null;
}

export function isChainAdmin(role: string | null | undefined): boolean {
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

const ABSENT = [404, 405, 501];

/* ── Report ───────────────────────────────────────────────────────────── */

const REPORT_REASONS = [
  { value: "spam", get label() { return useI18n.getState().t("ui.spam", "Spam"); } },
  { value: "harassment", get label() { return useI18n.getState().t("ui.harassment", "Harassment"); } },
  { value: "copyright", get label() { return useI18n.getState().t("ui.copyrightPlagiarism", "Copyright / plagiarism"); } },
  { value: "scam_fraud", get label() { return useI18n.getState().t("ui.scamFraud", "Scam/Fraud"); } },
  { value: "other", get label() { return useI18n.getState().t("profile.otherIdentity", "Other"); } },
];

export function ReportChainButton({ chainId, chainTitle }: { chainId: number; chainTitle?: string }) {
  const t = useT();
  const { toast } = useToast();
  const { isAuthenticated } = useAuthStore();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("spam");
  const [details, setDetails] = useState("");
  const [sending, setSending] = useState(false);

  if (!isAuthenticated) return null;

  async function submit() {
    setSending(true);
    let result = await fetchJson(`/api/chains/${chainId}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // The API stores a single reason string; fold the details into it.
      body: JSON.stringify({
        reason: details.trim() ? `${reason}: ${details.trim()}`.slice(0, 500) : reason,
        details: details.trim() || undefined,
      }),
    });
    if (!result.ok && ABSENT.includes(result.status)) {
      result = await fetchJson("/api/support/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetType: "other",
          targetId: chainId,
          reason,
          category: reason,
          details: t("ui.chain", "Chain #{{v1}}{{v2}}: {{v3}}", { v1: chainId, v2: chainTitle ? ` "${chainTitle}"` : "", v3: details.trim() || reason }),
        }),
      });
    }
    setSending(false);
    if (result.ok) {
      setOpen(false);
      setDetails("");
      toast({ title: t("chains.reportSent", "Report submitted. Thanks, our team will review it.") });
    } else {
      toast({ title: errorText(result, t("chains.reportFailed", "Could not submit your report.")), variant: "destructive" });
    }
  }

  return (
    <>
      <Button
        type="button" variant="outline" size="sm" className="min-h-11 gap-1.5 rounded-xl text-xs"
        onClick={() => setOpen(true)}
        aria-label={t("chains.reportChain", "Report this chain")}
      >
        <Flag className="h-3.5 w-3.5" aria-hidden="true" />
        {t("chains.report", "Report")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="rounded-2xl sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("chains.reportChain", "Report this chain")}</DialogTitle>
            <DialogDescription>
              {t("chains.reportHint", "Choose a reason and add context if helpful.")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="chain-report-reason">{t("chains.reportReason", "Reason")}</Label>
              <select
                id="chain-report-reason"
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
              <Label htmlFor="chain-report-details">{t("chains.reportDetails", "Details (optional)")}</Label>
              <Textarea
                id="chain-report-details" rows={4} maxLength={2000}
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
              {t("chains.sendReport", "Send report")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ── Admin hide / delete ──────────────────────────────────────────────── */

export function AdminChainControls({
  chainId, chainTitle, isHidden, onHiddenChange, onDeleted,
}: {
  chainId: number;
  chainTitle?: string;
  isHidden?: boolean;
  onHiddenChange?: (hidden: boolean) => void;
  onDeleted?: () => void;
}) {
  const t = useT();
  const { toast } = useToast();
  const { user } = useAuthStore();
  const [hidden, setHidden] = useState(!!isHidden);
  const [acting, setActing] = useState<"hide" | "delete" | null>(null);

  useEffect(() => { setHidden(!!isHidden); }, [isHidden]);

  if (!isChainAdmin(user?.role)) return null;

  async function toggleHidden() {
    const next = !hidden;
    setActing("hide");
    const attempts = [
      { path: `/api/chains/admin/${chainId}/${next ? "hide" : "unhide"}`, method: "POST", body: {} },
      { path: `/api/chains/${chainId}/hide`, method: "POST", body: { hidden: next } },
      { path: `/api/chains/${chainId}/admin`, method: "PATCH", body: { isHidden: next } },
    ];
    let result: { ok: boolean; status: number; data: any } = { ok: false, status: 0, data: null };
    for (const attempt of attempts) {
      result = await fetchJson(attempt.path, {
        method: attempt.method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(attempt.body),
      });
      if (result.ok || !ABSENT.includes(result.status)) break;
    }
    setActing(null);
    if (result.ok) {
      const confirmed = typeof result.data?.chain?.isHidden === "boolean"
        ? result.data.chain.isHidden
        : typeof result.data?.isHidden === "boolean"
          ? result.data.isHidden
          : typeof result.data?.hidden === "boolean"
            ? result.data.hidden
            : next;
      setHidden(confirmed);
      onHiddenChange?.(confirmed);
      toast({
        title: confirmed
          ? t("chains.hiddenToast", "Chain hidden from discovery.")
          : t("chains.unhiddenToast", "Chain is visible again."),
      });
    } else {
      toast({
        title: ABSENT.includes(result.status)
          ? t("chains.hideUnavailable", "Hiding chains is not available yet.")
          : errorText(result, t("chains.hideFailed", "Could not update this chain's visibility.")),
        variant: "destructive",
      });
    }
  }

  async function remove() {
    if (!window.confirm(t("chains.adminDeleteConfirm", "Permanently delete this chain? This cannot be undone."))) return;
    setActing("delete");
    const result = await fetchJson(`/api/chains/${chainId}`, { method: "DELETE" });
    setActing(null);
    if (result.ok) {
      toast({ title: t("chains.deletedToast", "Chain deleted.") });
      onDeleted?.();
    } else {
      toast({ title: errorText(result, t("chains.deleteFailed", "Could not delete this chain.")), variant: "destructive" });
    }
  }

  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2"
      role="group"
      aria-label={t("chains.adminControls", "Admin controls")}
    >
      <span className="inline-flex items-center gap-1.5 text-xs font-medium">
        <ShieldCheck className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
        {t("chains.admin", "Admin")}
      </span>
      {hidden && (
        <Badge className="border border-amber-500/30 bg-amber-500/15 text-[10px] text-amber-700 dark:text-amber-300">
          {t("chains.hiddenBadge", "Hidden")}
        </Badge>
      )}
      <Button
        type="button" variant="outline" size="sm" className="min-h-11 gap-1.5 rounded-xl text-xs"
        disabled={acting !== null}
        aria-pressed={hidden}
        aria-label={`${hidden ? t("chains.unhide", "Unhide chain") : t("chains.hide", "Hide chain")}${chainTitle ? `: ${chainTitle}` : ""}`}
        onClick={() => void toggleHidden()}
      >
        {acting === "hide"
          ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          : hidden
            ? <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            : <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />}
        {hidden ? t("chains.unhide", "Unhide") : t("chains.hide", "Hide")}
      </Button>
      <Button
        type="button" variant="outline" size="sm"
        className="min-h-11 gap-1.5 rounded-xl text-xs text-destructive hover:text-destructive"
        disabled={acting !== null}
        aria-label={`${t("common.delete", "Delete")}${chainTitle ? `: ${chainTitle}` : ""}`}
        onClick={() => void remove()}
      >
        {acting === "delete"
          ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
        {t("common.delete", "Delete")}
      </Button>
    </div>
  );
}

/* ── Private-chain invites ────────────────────────────────────────────── */

async function respondToInvite(
  invite: ChainInvite,
  action: "accept" | "decline",
): Promise<{ ok: boolean; status: number; data: any }> {
  const inviteId = invite.inviteId ?? invite.id;
  const chainId = inviteChainId(invite);
  const attempts: string[] = [];
  if (chainId) attempts.push(`/api/chains/${chainId}/invites/${action}`);
  if (inviteId && inviteId !== chainId) attempts.push(`/api/chains/invites/${inviteId}/${action}`);
  let result: { ok: boolean; status: number; data: any } = { ok: false, status: 0, data: null };
  for (const path of attempts) {
    result = await fetchJson(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    if (result.ok || !ABSENT.includes(result.status)) break;
  }
  return result;
}

export function ChainInvitesPanel() {
  const t = useT();
  const { toast } = useToast();
  const { isAuthenticated } = useAuthStore();
  const [state, setState] = useState<
    | { kind: "loading" }
    | { kind: "error"; message: string; unavailable: boolean }
    | { kind: "ready"; rows: ChainInvite[] }
  >({ kind: "loading" });
  const [actingKey, setActingKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!isAuthenticated) {
      setState({ kind: "ready", rows: [] });
      return;
    }
    setState({ kind: "loading" });
    const result = await fetchMyInvites();
    if (result.ok) {
      const rows = asInviteList(result.data).filter(
        (invite) => !inviteStatus(invite) || ["pending", "invited"].includes(inviteStatus(invite)),
      );
      setState({ kind: "ready", rows });
    } else {
      const unavailable = ABSENT.includes(result.status);
      setState({
        kind: "error",
        unavailable,
        message: unavailable
          ? t("chains.invitesUnavailable", "Chain invites are not available yet.")
          : errorText(result, t("chains.invitesFailed", "Could not load your chain invites.")),
      });
    }
  }, [isAuthenticated, t]);

  useEffect(() => { void load(); }, [load]);

  async function respond(invite: ChainInvite, action: "accept" | "decline") {
    const key = String(invite.inviteId ?? invite.id ?? inviteChainId(invite) ?? "");
    setActingKey(key);
    const result = await respondToInvite(invite, action);
    setActingKey(null);
    if (result.ok) {
      setState((prev) => prev.kind === "ready"
        ? { kind: "ready", rows: prev.rows.filter((row) => row !== invite) }
        : prev);
      toast({
        title: action === "accept"
          ? t("chains.inviteAccepted", "Invite accepted, you can now view and join this chain.")
          : t("chains.inviteDeclined", "Invite declined."),
      });
    } else {
      toast({
        title: ABSENT.includes(result.status)
          ? t("chains.invitesUnavailable", "Chain invites are not available yet.")
          : errorText(result, t("chains.inviteRespondFailed", "Could not respond to this invite.")),
        variant: "destructive",
      });
    }
  }

  if (!isAuthenticated) return null;
  if (state.kind === "loading") {
    return (
      <div aria-busy="true" aria-label={t("common.loading", "Loading…")}>
        <Skeleton className="h-24 w-full rounded-2xl" />
      </div>
    );
  }
  if (state.kind === "error") {
    // A missing invites endpoint must not block chain discovery.
    if (state.unavailable) return null;
    return (
      <div role="alert" className="rounded-2xl border border-dashed border-border px-4 py-6 text-center">
        <p className="text-sm text-muted-foreground">{state.message}</p>
        <Button type="button" variant="outline" size="sm" className="mt-3 min-h-11 gap-1.5" onClick={() => void load()}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          {t("common.retry", "Retry")}
        </Button>
      </div>
    );
  }
  if (state.rows.length === 0) return null;

  return (
    <section aria-labelledby="chain-invites-heading" className="space-y-3">
      <h2 id="chain-invites-heading" className="flex items-center gap-2 text-base font-semibold">
        <Lock className="h-4 w-4 text-primary" aria-hidden="true" />
        {t("chains.invitesTitle", "Chain invites for you")}
        <span className="rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-bold leading-none text-primary-foreground">
          {state.rows.length}
        </span>
      </h2>
      <ul className="space-y-3">
        {state.rows.map((invite, index) => {
          const chainId = inviteChainId(invite);
          const title = invite.chain?.title ?? invite.chainTitle ?? invite.title ?? t("chains.untitled", "Untitled chain");
          const inviter = invite.inviter?.displayName ?? invite.inviter?.username
            ?? invite.inviterName ?? invite.inviterUsername
            ?? invite.chain?.creatorName ?? invite.chain?.creatorUsername;
          const isPrivate = invite.isPublic === false || invite.chain?.isPublic === false;
          const key = String(invite.inviteId ?? invite.id ?? chainId ?? index);
          return (
            <li key={key} className="rounded-2xl border border-border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-1.5 font-semibold">
                    <Link2 className="h-4 w-4 text-primary" aria-hidden="true" />
                    {title}
                    {isPrivate && (
                      <Badge variant="outline" className="gap-1 text-[10px]">
                        <Lock className="h-3 w-3" aria-hidden="true" />
                        {t("chains.private", "Private")}
                      </Badge>
                    )}
                  </p>
                  {inviter && (
                    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      {t("chains.invitedBy", "Invited by {{name}}", { name: inviter })}
                      <AiBadge isAi={resolveIsAi(invite, invite.inviter, invite.chain)} />
                    </p>
                  )}
                  {isPrivate && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t("chains.privateInviteHint", "This chain is private. Accept the invite to view it and add your link.")}
                    </p>
                  )}
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  type="button" size="sm" className="min-h-11 gap-1.5 rounded-xl"
                  disabled={actingKey === key}
                  aria-label={`${t("chains.acceptInvite", "Accept invite")}: ${title}`}
                  onClick={() => void respond(invite, "accept")}
                >
                  {actingKey === key
                    ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    : <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                  {t("chains.acceptInvite", "Accept invite")}
                </Button>
                {chainId && (
                  <Button asChild variant="outline" size="sm" className="min-h-11 rounded-xl">
                    <Link href={`/chains/${chainId}`}>{t("chains.viewChain", "View chain")}</Link>
                  </Button>
                )}
                <Button
                  type="button" variant="ghost" size="sm"
                  className="min-h-11 gap-1.5 rounded-xl text-muted-foreground"
                  disabled={actingKey === key}
                  aria-label={`${t("chains.declineInvite", "Decline invite")}: ${title}`}
                  onClick={() => void respond(invite, "decline")}
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  {t("chains.declineInvite", "Decline")}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Shown when a chain cannot be loaded (private chains 404 for non-invitees):
 * if the viewer holds an invite for this chain, offer accept-then-view
 * instead of a dead "not found".
 */
export function PrivateChainInviteGate({
  chainId, onAccepted,
}: {
  chainId: number;
  onAccepted: () => void;
}) {
  const t = useT();
  const { toast } = useToast();
  const { isAuthenticated } = useAuthStore();
  const [invite, setInvite] = useState<ChainInvite | null>(null);
  const [checked, setChecked] = useState(false);
  const [acting, setActing] = useState(false);

  useEffect(() => {
    if (!isAuthenticated || !Number.isInteger(chainId) || chainId <= 0) {
      setChecked(true);
      return;
    }
    let cancelled = false;
    (async () => {
      const result = await fetchMyInvites();
      if (cancelled) return;
      if (result.ok) {
        const match = asInviteList(result.data).find(
          (row) => inviteChainId(row) === chainId
            && (!inviteStatus(row) || ["pending", "invited", "accepted"].includes(inviteStatus(row))),
        );
        setInvite(match ?? null);
      }
      setChecked(true);
    })();
    return () => { cancelled = true; };
  }, [chainId, isAuthenticated]);

  if (!checked || !invite) return null;
  const alreadyAccepted = inviteStatus(invite) === "accepted";

  async function accept() {
    if (!invite) return;
    setActing(true);
    const result = await respondToInvite(invite, "accept");
    setActing(false);
    if (result.ok) {
      toast({ title: t("chains.inviteAccepted", "Invite accepted, you can now view and join this chain.") });
      onAccepted();
    } else {
      toast({
        title: ABSENT.includes(result.status)
          ? t("chains.invitesUnavailable", "Chain invites are not available yet.")
          : errorText(result, t("chains.inviteRespondFailed", "Could not respond to this invite.")),
        variant: "destructive",
      });
    }
  }

  return (
    <div className="mx-auto mt-6 max-w-md rounded-2xl border border-border bg-card p-5 text-center">
      <Lock className="mx-auto mb-3 h-8 w-8 text-primary" aria-hidden="true" />
      <p className="font-semibold">{t("chains.privateInviteTitle", "You were invited to this private chain")}</p>
      <p className="mt-1 text-sm text-muted-foreground">
        {alreadyAccepted
          ? t("chains.privateAcceptedHint", "Your invite is accepted. Try loading the chain again.")
          : t("chains.privateInviteHint", "This chain is private. Accept the invite to view it and add your link.")}
      </p>
      <Button
        type="button" className="mt-4 min-h-11 gap-1.5 rounded-xl"
        disabled={acting}
        onClick={() => (alreadyAccepted ? onAccepted() : void accept())}
      >
        {acting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {alreadyAccepted
          ? t("chains.viewChain", "View chain")
          : t("chains.acceptInvite", "Accept invite")}
      </Button>
    </div>
  );
}

/* ── Entry-level report / admin hide ──────────────────────────────────── */

/**
 * Report one link in a chain (POST /api/chains/:id/entries/:entryId/report).
 * The chain-level ReportChainButton above reports the whole chain; this
 * targets the single entry so moderators can hide just that link.
 */
export function ReportChainEntryButton({
  chainId, entryId, entryTitle,
}: {
  chainId: number;
  entryId: number;
  entryTitle?: string | null;
}) {
  const t = useT();
  const { toast } = useToast();
  const { isAuthenticated, user } = useAuthStore();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("spam");
  const [details, setDetails] = useState("");
  const [sending, setSending] = useState(false);

  if (!isAuthenticated || !user) return null;

  async function submit() {
    setSending(true);
    const result = await fetchJson(`/api/chains/${chainId}/entries/${entryId}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reason: details.trim() ? `${reason}: ${details.trim()}`.slice(0, 500) : reason,
      }),
    });
    setSending(false);
    if (result.ok) {
      setOpen(false);
      setDetails("");
      toast({ title: t("chains.entryReportSent", "Report submitted. Thanks, our team will review this link.") });
    } else {
      toast({ title: errorText(result, t("chains.reportFailed", "Could not submit your report.")), variant: "destructive" });
    }
  }

  return (
    <>
      <Button
        type="button" variant="ghost" size="sm" className="min-h-11 gap-1.5 rounded-xl text-xs text-muted-foreground"
        onClick={() => setOpen(true)}
        aria-label={`${t("chains.reportEntry", "Report this link")}${entryTitle ? `: ${entryTitle}` : ""}`}
      >
        <Flag className="h-3.5 w-3.5" aria-hidden="true" />
        {t("chains.report", "Report")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="rounded-2xl sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("chains.reportEntry", "Report this link")}</DialogTitle>
            <DialogDescription>
              {t("chains.reportEntryHint", "This reports the single link, not the whole chain. Choose a reason and add context if helpful.")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor={`chain-entry-report-reason-${entryId}`}>{t("chains.reportReason", "Reason")}</Label>
              <select
                id={`chain-entry-report-reason-${entryId}`}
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
              <Label htmlFor={`chain-entry-report-details-${entryId}`}>{t("chains.reportDetails", "Details (optional)")}</Label>
              <Textarea
                id={`chain-entry-report-details-${entryId}`} rows={4} maxLength={2000}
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
              {t("chains.sendReport", "Send report")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Admin soft-hide / restore for one chain entry. */
export function AdminChainEntryControls({
  chainId, entryId, entryTitle, isHidden, onHiddenChange,
}: {
  chainId: number;
  entryId: number;
  entryTitle?: string | null;
  isHidden?: boolean;
  onHiddenChange?: (hidden: boolean) => void;
}) {
  const t = useT();
  const { toast } = useToast();
  const { user } = useAuthStore();
  const [hidden, setHidden] = useState(!!isHidden);
  const [acting, setActing] = useState(false);

  useEffect(() => { setHidden(!!isHidden); }, [isHidden]);

  if (!isChainAdmin(user?.role)) return null;

  async function toggleHidden() {
    const next = !hidden;
    setActing(true);
    const result = await fetchJson(
      `/api/chains/admin/${chainId}/entries/${entryId}/${next ? "hide" : "unhide"}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) },
    );
    setActing(false);
    if (result.ok) {
      const confirmed = typeof result.data?.entry?.isHidden === "boolean" ? result.data.entry.isHidden : next;
      setHidden(confirmed);
      onHiddenChange?.(confirmed);
      toast({
        title: confirmed
          ? t("chains.entryHiddenToast", "Link hidden from the chain.")
          : t("chains.entryUnhiddenToast", "Link is visible again."),
      });
    } else {
      toast({ title: errorText(result, t("chains.entryHideFailed", "Could not update this link's visibility.")), variant: "destructive" });
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {hidden && (
        <Badge className="border border-amber-500/30 bg-amber-500/15 text-[10px] text-amber-700 dark:text-amber-300">
          {t("chains.hiddenBadge", "Hidden")}
        </Badge>
      )}
      <Button
        type="button" variant="ghost" size="sm" className="min-h-11 gap-1.5 rounded-xl text-xs"
        disabled={acting}
        aria-pressed={hidden}
        aria-label={`${hidden ? t("chains.unhideEntry", "Unhide link") : t("chains.hideEntry", "Hide link")}${entryTitle ? `: ${entryTitle}` : ""}`}
        onClick={() => void toggleHidden()}
      >
        {acting
          ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          : hidden
            ? <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            : <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />}
        {hidden ? t("chains.unhide", "Unhide") : t("chains.hide", "Hide")}
      </Button>
    </span>
  );
}
