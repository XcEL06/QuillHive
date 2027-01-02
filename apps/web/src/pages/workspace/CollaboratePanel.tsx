import { useEffect, useState, useCallback, useRef } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { Link } from "wouter";
import { apiFetch } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { useFeature } from "@/lib/features";
import {
  Handshake, Check, X, Inbox as InboxIcon, Send, Briefcase,
  DollarSign, Calendar, MessageSquare, ChevronDown, ChevronUp, Loader2,
  Clock, CheckCircle2, XCircle, AlertCircle, RefreshCw, DoorOpen, Search,
} from "lucide-react";
import { getInitials } from "@/lib/utils";
import { statusLabel } from "./labels";
import { useT, useI18n } from "@/lib/i18n";

interface UserSnippet { id: number; username: string; displayName: string; avatarUrl: string | null }
interface CollabRequest {
  id: number; senderId: number; receiverId: number; message: string;
  status: "pending" | "accepted" | "rejected"; createdAt: string; updatedAt: string;
  sender?: UserSnippet; receiver?: UserSnippet;
}
interface CommissionRequest {
  id: number; fromUserId: number; toCreatorId: number; serviceListingId: number | null;
  title: string; description: string; budget: number | null; currency: string;
  deadline: string | null; status: string; creatorResponse: string | null;
  respondedAt: string | null; createdAt: string; updatedAt: string;
  fromUser?: UserSnippet; toUser?: UserSnippet;
}

const COMMISSION_STATUS: Record<string, { label: string; icon: typeof Clock; cls: string }> = {
  pending:        { get label() { return useI18n.getState().t("groups.pending", "Pending"); },        icon: Clock,         cls: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800" },
  accepted:       { get label() { return useI18n.getState().t("ui.accepted", "Accepted"); },       icon: CheckCircle2,  cls: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800" },
  declined:       { get label() { return useI18n.getState().t("ui.declined", "Declined"); },       icon: XCircle,       cls: "bg-red-500/10 text-red-600 dark:text-red-400 border-red-200 dark:border-red-800" },
  counter_offered:{ get label() { return useI18n.getState().t("ui.counterOffer", "Counter Offer"); },  icon: RefreshCw,     cls: "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-800" },
  delivered:      { get label() { return useI18n.getState().t("messages.delivered", "Delivered"); },      icon: CheckCircle2,  cls: "bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-200 dark:border-violet-800" },
  completed:      { get label() { return useI18n.getState().t("ui.completed", "Completed"); },      icon: CheckCircle2,  cls: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800" },
  cancelled:      { get label() { return useI18n.getState().t("ui.cancelled", "Cancelled"); },      icon: XCircle,       cls: "bg-muted text-muted-foreground border-border" },
  expired:        { get label() { return useI18n.getState().t("ui.expired", "Expired"); },        icon: Clock,         cls: "bg-muted text-muted-foreground border-border" },
  payment_pending:{ get label() { return useI18n.getState().t("ui.paymentPending", "Payment pending"); }, icon: Clock,         cls: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800" },
};


export const COLLABORATION_MESSAGE_MAX = 2_000;

/** Pure draft validation so the send form rules are unit testable. */
export function validateCollaborationDraft(
  receiverId: number | null,
  message: string,
): string | null {
  if (!receiverId || !Number.isInteger(receiverId) || receiverId <= 0) {
    return "Choose who you want to collaborate with first.";
  }
  const trimmed = message.trim();
  if (!trimmed) return "Write a short message about what you want to make together.";
  if (trimmed.length > COLLABORATION_MESSAGE_MAX) {
    return `Message must be ${COLLABORATION_MESSAGE_MAX.toLocaleString()} characters or fewer.`;
  }
  return null;
}

/** Human send errors only: server wording when present, never a status code. */
export function collaborationSendError(status: number, payload: unknown): string {
  const serverError = (payload as { error?: unknown } | null)?.error;
  if (typeof serverError === "string" && serverError.trim() && serverError !== "Unauthorized" && serverError !== "Forbidden") {
    return serverError;
  }
  if (status === 401) return "Your session has expired. Sign in again, then resend your request.";
  if (status === 403) return "You cannot send a collaboration request to this person.";
  if (status === 404) return "That person could not be found. Search again and pick someone else.";
  if (status === 429) return "You have sent several requests recently. Wait a minute, then try again.";
  return "Could not send your collaboration request. Check your connection and try again.";
}

interface RecipientOption extends UserSnippet { bio?: string | null; isAi?: boolean }

function SendCollaborationForm({
  pendingReceiverIds, onSent,
}: {
  pendingReceiverIds: Set<number>;
  onSent: (result: { duplicate: boolean; request: CollabRequest | null }) => Promise<void>;
}) {
  const t = useT();
  const { toast } = useToast();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<RecipientOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [selected, setSelected] = useState<RecipientOption | null>(null);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState("");
  const searchSeq = useRef(0);

  useEffect(() => {
    const q = query.trim();
    if (selected || q.length < 2) {
      setResults([]);
      setSearched(false);
      setSearching(false);
      setSearchError("");
      return;
    }
    const seq = ++searchSeq.current;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        // Existing people search: excludes you, blocked accounts and
        // people who opted out of discovery.
        const res = await apiFetch(`/api/users/search?q=${encodeURIComponent(q)}&limit=8`);
        const data = await res.json().catch(() => null);
        if (seq !== searchSeq.current) return;
        if (!res.ok || !Array.isArray(data)) {
          setResults([]);
          setSearchError(t("workspace.collabSearchFailed", "Could not search people right now. Check your connection and try again."));
        } else {
          setResults(data.filter((u: any) => Number.isInteger(u?.id) && u?.username));
          setSearchError("");
        }
        setSearched(true);
      } catch {
        if (seq !== searchSeq.current) return;
        setResults([]);
        setSearched(true);
        setSearchError(t("workspace.collabSearchFailed", "Could not search people right now. Check your connection and try again."));
      } finally {
        if (seq === searchSeq.current) setSearching(false);
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [query, selected, t]);

  const alreadyPending = selected !== null && pendingReceiverIds.has(selected.id);

  async function submit() {
    const problem = validateCollaborationDraft(selected?.id ?? null, message);
    if (problem) { setFormError(problem); return; }
    if (alreadyPending) {
      setFormError(t("workspace.collabAlreadyPending", "You already have a pending request to this person. It is in Sent collaborations below."));
      return;
    }
    setSending(true);
    setFormError("");
    try {
      const res = await apiFetch("/api/collaboration/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ receiverId: selected!.id, message: message.trim() }),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) throw new Error(collaborationSendError(res.status, payload));
      const duplicate = payload?.duplicate === true;
      toast({
        title: duplicate
          ? t("workspace.collabAlreadyPendingToast", "Request already pending")
          : t("profile.collaborationRequestSent", "Collaboration request sent!"),
        description: duplicate
          ? t("workspace.collabAlreadyPendingDesc", "You already asked this person. Your first request is still waiting for their reply.")
          : t("workspace.collabSentDesc", "They will be notified. Track it under Sent collaborations."),
      });
      setSelected(null);
      setQuery("");
      setMessage("");
      setResults([]);
      await onSent({ duplicate, request: payload?.request ?? null });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : collaborationSendError(0, null));
    } finally {
      setSending(false);
    }
  }

  return (
    <Card className="space-y-5 p-5 sm:p-6">
      <div>
        <h3 className="flex items-center gap-2 font-semibold">
          <Handshake className="h-4 w-4 text-primary" aria-hidden="true" />
          {t("workspace.collabSendTitle", "Send a collaboration request")}
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {t("workspace.collabSendHint", "Pick a person, say what you want to make together, and send. If they accept, a collaboration room opens for you both.")}
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="collab-recipient-search">{t("workspace.collabRecipient", "Who do you want to work with?")}</Label>
        {selected ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border p-3">
            <Avatar className="h-9 w-9">
              {selected.avatarUrl && <AvatarImage src={selected.avatarUrl} alt="" />}
              <AvatarFallback className="text-xs">{getInitials(selected.displayName || selected.username)}</AvatarFallback>
            </Avatar>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{selected.displayName || selected.username}</span>
              <span className="block truncate text-xs text-muted-foreground">@{selected.username}</span>
            </span>
            <Button
              type="button" variant="outline" size="sm" className="min-h-11"
              onClick={() => { setSelected(null); setQuery(""); setFormError(""); }}
            >
              {t("workspace.collabChangeRecipient", "Change")}
            </Button>
          </div>
        ) : (
          <>
            <div className="relative">
              <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              {searching && <Loader2 className="absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" aria-hidden="true" />}
              <Input
                id="collab-recipient-search"
                className="min-h-11 ps-9 pe-9"
                placeholder={t("workspace.collabSearchPlaceholder", "Search by name or @username")}
                value={query}
                autoComplete="off"
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            {query.trim().length === 1 && (
              <p className="text-xs text-muted-foreground">{t("workspace.collabSearchMore", "Type at least 2 characters to search.")}</p>
            )}
            {searchError && <p role="alert" className="text-sm text-destructive">{searchError}</p>}
            {!searching && searched && !searchError && results.length === 0 && (
              <p className="text-sm text-muted-foreground">
                {t("workspace.collabNoResults", "No one found for that search. Try their exact @username, or find people in Find Talent.")}
              </p>
            )}
            {results.length > 0 && (
              <ul className="max-h-64 space-y-2 overflow-y-auto pe-1" aria-label={t("workspace.collabResults", "People you can invite")}>
                {results.map((person) => (
                  <li key={person.id}>
                    <button
                      type="button"
                      className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-start hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => { setSelected(person); setResults([]); setFormError(""); }}
                    >
                      <Avatar className="h-9 w-9 shrink-0">
                        {person.avatarUrl && <AvatarImage src={person.avatarUrl} alt="" />}
                        <AvatarFallback className="text-xs">{getInitials(person.displayName || person.username)}</AvatarFallback>
                      </Avatar>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{person.displayName || person.username}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          @{person.username}{person.bio ? ` · ${person.bio}` : ""}
                        </span>
                      </span>
                      {pendingReceiverIds.has(person.id) && (
                        <Badge variant="secondary" className="shrink-0 text-[10px]">{t("groups.pending", "Pending")}</Badge>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {alreadyPending && (
          <p className="text-sm text-muted-foreground">
            {t("workspace.collabAlreadyPending", "You already have a pending request to this person. It is in Sent collaborations below.")}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="collab-message">{t("workspace.collabMessage", "Your message")}</Label>
        <Textarea
          id="collab-message"
          rows={4}
          maxLength={COLLABORATION_MESSAGE_MAX}
          placeholder={t("workspace.collabMessagePlaceholder", "Hi, I would love to work with you on...")}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
        <p className="text-end text-xs text-muted-foreground">{message.trim().length.toLocaleString()} / {COLLABORATION_MESSAGE_MAX.toLocaleString()}</p>
      </div>

      {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}

      <Button
        type="button" className="min-h-11 w-full gap-1.5 sm:w-auto"
        disabled={sending || alreadyPending}
        onClick={() => void submit()}
      >
        {sending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
        {t("workspace.collabSend", "Send collaboration request")}
      </Button>
    </Card>
  );
}

function CommissionStatusBadge({ status }: { status: string }) {
  const s = COMMISSION_STATUS[status] ?? { label: statusLabel(status), icon: AlertCircle, cls: "bg-muted text-muted-foreground" };
  const Icon = s.icon;
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full border ${s.cls}`}>
      <Icon className="w-3 h-3" />{s.label}
    </span>
  );
}

function CollabStatusPill({ status }: { status: CollabRequest["status"] }) {
  const map = { pending: "bg-yellow-500/10 text-yellow-600", accepted: "bg-green-500/10 text-green-600", rejected: "bg-red-500/10 text-red-600" } as const;
  return <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${map[status] ?? "bg-muted text-muted-foreground"}`}>{statusLabel(status)}</span>;
}

function CollabCard({ req, mode, onAct }: {
  req: CollabRequest; mode: "received" | "sent";
  onAct?: (id: number, status: "accepted" | "rejected") => Promise<void>;
}) {
  const t = useT();
  const [acting, setActing] = useState(false);
  const other = mode === "received" ? req.sender : req.receiver;

  const handleAct = async (status: "accepted" | "rejected") => {
    if (!onAct) return;
    setActing(true);
    await onAct(req.id, status);
    setActing(false);
  };

  return (
    <Card className="p-5 sm:p-6">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-3">
          <Avatar className="h-9 w-9">
            {other?.avatarUrl && <img src={other.avatarUrl} alt="" className="rounded-full object-cover w-full h-full" />}
            <AvatarFallback className="text-xs">{getInitials(other?.displayName || other?.username || "?")}</AvatarFallback>
          </Avatar>
          <div>
            <p className="text-xs text-muted-foreground">
              {mode === "received" ? t("ui.from", "From") : t("ui.to", "To")}{" "}
              <Link href={`/profile/${other?.username ?? ""}`} className="font-semibold text-foreground hover:text-primary transition-colors">
                {other?.displayName || other?.username || t("ui.unknown", "Unknown")}
              </Link>
            </p>
          </div>
        </div>
        <CollabStatusPill status={req.status} />
      </div>

      {req.message && <p className="text-sm leading-relaxed text-muted-foreground line-clamp-3 mb-4">{req.message}</p>}

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <p className="text-xs text-muted-foreground"><Timestamp value={req.createdAt} mode="date" /></p>
        <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
          {req.status === "accepted" && (
            <>
              <Link href="/workspace?tab=rooms" className="w-full sm:w-auto">
                <Button size="sm" className="min-h-11 w-full text-xs gap-1 sm:w-auto">
                  <DoorOpen className="w-3.5 h-3.5" /> {t("workspace.collabOpenRoom", "Open room")}
                </Button>
              </Link>
              <Link href={`/messages?userId=${mode === "received" ? req.senderId : req.receiverId}`} className="w-full sm:w-auto">
                <Button size="sm" variant="outline" className="min-h-11 w-full text-xs gap-1 sm:w-auto">
                  <MessageSquare className="w-3.5 h-3.5" /> {t("profile.message", "Message")}
                </Button>
              </Link>
            </>
          )}
          {mode === "received" && req.status === "pending" && onAct && (
            <>
              <Button size="sm" variant="outline" className="min-h-11 w-full text-xs gap-1 text-red-600 sm:w-auto hover:text-red-600" onClick={() => handleAct("rejected")} disabled={acting}>
                {acting ? <Loader2 className="w-3 h-3 animate-spin" /> : <X className="w-3 h-3" />} {t("messages.decline", "Decline")}
              </Button>
              <Button size="sm" className="min-h-11 w-full text-xs gap-1 bg-emerald-600 sm:w-auto hover:bg-emerald-700" onClick={() => handleAct("accepted")} disabled={acting}>
                {acting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />} {t("messages.accept", "Accept")}
              </Button>
            </>
          )}
        </div>
      </div>
    </Card>
  );
}

function CommissionCard({ commission, mode, onRespond, onAction }: {
  commission: CommissionRequest; mode: "received" | "sent";
  onRespond?: (id: number, status: string, response: string) => Promise<void>;
  onAction?: (id: number, action: string) => Promise<void>;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const [responding, setResponding] = useState(false);
  const [respText, setRespText] = useState("");
  const [acting, setActing] = useState(false);
  const counterpart = mode === "received" ? commission.fromUser : commission.toUser;
  const canRespond = mode === "received" && commission.status === "pending";

  const handleAct = async (status: string) => {
    if (!onRespond) return;
    setActing(true);
    await onRespond(commission.id, status, respText);
    setActing(false);
    setResponding(false);
    setRespText("");
  };

  return (
    <Card className="overflow-hidden border-border">
      <div className="p-5 sm:p-6">
        <div className="flex items-start gap-3">
          <Avatar className="h-9 w-9 shrink-0">
            {counterpart?.avatarUrl && <img src={counterpart.avatarUrl} alt="" className="rounded-full object-cover w-full h-full" />}
            <AvatarFallback className="bg-primary/10 text-primary text-xs">{getInitials(counterpart?.displayName || counterpart?.username || "?")}</AvatarFallback>
          </Avatar>
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-xs text-muted-foreground">
                  {mode === "received" ? t("ui.from", "From") : t("ui.to", "To")}{" "}
                  <Link href={`/profile/${counterpart?.username ?? ""}`} className="font-semibold text-foreground hover:text-primary transition-colors">
                    {counterpart?.displayName || counterpart?.username || t("ui.unknown", "Unknown")}
                  </Link>
                </p>
                <h4 className="font-semibold text-sm mt-0.5 line-clamp-1">{commission.title}</h4>
              </div>
              <CommissionStatusBadge status={commission.status} />
            </div>
            <div className="flex items-center gap-x-3 gap-y-2 mt-2 flex-wrap">
              {commission.budget && (
                <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
                  <DollarSign className="w-3 h-3" />{commission.currency} {commission.budget.toLocaleString()}
                </span>
              )}
              {commission.deadline && (
                <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
                  <Calendar className="w-3 h-3" />{t("ui.by", "By")} {new Date(commission.deadline).toLocaleDateString(undefined, { dateStyle: "medium" })}
                </span>
              )}
              <span className="text-xs text-muted-foreground ml-auto"><Timestamp value={commission.createdAt} mode="date" /></span>
            </div>
          </div>
        </div>

        <button
          className="mt-4 flex min-h-11 w-full items-center text-left text-xs text-muted-foreground flex items-center gap-1 hover:text-foreground transition-colors"
          onClick={() => setExpanded(v => !v)}
        >
          {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          {expanded ? t("ui.hideDetails", "Hide details") : t("ui.showDetails", "Show details")}
        </button>
      </div>

      {expanded && (
        <div className="px-5 pb-5 border-t border-border pt-5 space-y-5 sm:px-6 sm:pb-6">
          <div>
            <p className="text-xs font-medium text-muted-foreground mb-2">{t("ui.projectBrief", "Project Brief")}</p>
            <div className="bg-muted/40 rounded-xl p-4 text-sm text-foreground whitespace-pre-wrap leading-relaxed">{commission.description}</div>
          </div>

          {commission.creatorResponse && (
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-2 flex items-center gap-1">
                <MessageSquare className="w-3 h-3" /> {t("ui.response", "Response")}
              </p>
              <div className={`rounded-xl p-4 text-sm leading-relaxed whitespace-pre-wrap border ${COMMISSION_STATUS[commission.status]?.cls ?? "bg-muted/40 border-border"}`}>
                {commission.creatorResponse}
              </div>
            </div>
          )}

          {onAction && (
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              {mode === "sent" && commission.status === "counter_offered" && (
                <>
                  <Button size="sm" className="min-h-11 w-full text-xs bg-emerald-600 hover:bg-emerald-700 sm:w-auto" onClick={() => void onAction(commission.id, "accepted")}>{t("ui.acceptCounterOffer", "Accept counter-offer")}</Button>
                  <Button size="sm" variant="destructive" className="min-h-11 w-full text-xs sm:w-auto" onClick={() => void onAction(commission.id, "declined")}>{t("ui.declineCounterOffer", "Decline counter-offer")}</Button>
                </>
              )}
              {mode === "received" && commission.status === "accepted" && (
                <Button size="sm" className="min-h-11 w-full text-xs sm:w-auto" onClick={() => void onAction(commission.id, "delivered")}>{t("ui.markDelivered", "Mark delivered")}</Button>
              )}
              {mode === "sent" && commission.status === "delivered" && (
                <>
                  <Button size="sm" className="min-h-11 w-full text-xs bg-emerald-600 hover:bg-emerald-700 sm:w-auto" onClick={() => void onAction(commission.id, "completed")}>{t("ui.markCompleteReleasePendingEarnings", "Mark complete & release pending earnings")}</Button>
                  <span className="w-full text-xs text-muted-foreground">{t("ui.noThirdPartyEscrowIsHeld", "No third-party escrow is held. Completing moves the creator's earnings from pending to available in QuillHive's ledger; payout is then processed manually.")}</span>
                  <Button size="sm" variant="outline" className="min-h-11 w-full text-xs sm:w-auto" onClick={() => void onAction(commission.id, "accepted")}>{t("ui.requestRevisions", "Request revisions")}</Button>
                </>
              )}
              {["pending", "counter_offered", "accepted"].includes(commission.status) && (
                <Button size="sm" variant="outline" className="min-h-11 w-full text-xs sm:w-auto" onClick={() => void onAction(commission.id, "cancelled")}>{t("common.cancel", "Cancel")}</Button>
              )}
            </div>
          )}
          {canRespond && (
            <div className="space-y-3">
              {responding && (
                <Textarea
                  value={respText}
                  onChange={e => setRespText(e.target.value)}
                  placeholder={t("ui.optionalMessage", "Optional message…")}
                  rows={3}
                  className="text-sm"
                />
              )}
              <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                <Button size="sm" variant="outline" className="min-h-11 w-full text-xs gap-1 sm:w-auto" onClick={() => setResponding(v => !v)}>
                  {responding ? <ChevronUp className="w-3 h-3" /> : <MessageSquare className="w-3 h-3" />}
                  {responding ? t("common.cancel", "Cancel") : t("ui.addResponse_1a8e79", "Add response")}
                </Button>
                <Button size="sm" variant="destructive" className="min-h-11 w-full text-xs gap-1 sm:w-auto" onClick={() => handleAct("declined")} disabled={acting}>
                  {acting ? <Loader2 className="w-3 h-3 animate-spin" /> : <X className="w-3 h-3" />} {t("messages.decline", "Decline")}
                </Button>
                <Button size="sm" className="min-h-11 w-full text-xs gap-1 bg-emerald-600 hover:bg-emerald-700 sm:w-auto" onClick={() => handleAct("accepted")} disabled={acting}>
                  {acting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />} {t("messages.accept", "Accept")}
                </Button>
                <Button size="sm" variant="outline" className="min-h-11 w-full text-xs gap-1 sm:w-auto" disabled={acting} onClick={() => {
                  const amount = window.prompt("Counter-offer budget", commission.budget ? String(commission.budget) : "");
                  if (!amount) return;
                  void (async () => {
                    setActing(true);
                    try {
                      const res = await apiFetch(`/api/services/commissions/${commission.id}/respond`, {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ status: "counter_offered", counterBudget: Number(amount), counterCurrency: commission.currency, response: respText.trim() || undefined }),
                      });
                      if (!res.ok) throw new Error("Counter-offer failed");
                      window.location.reload();
                    } finally { setActing(false); }
                  })();
                }}>
                  {t("ui.counterOffer_07a56e", "Counter-offer")}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

export function CollaboratePanel() {
  const t = useT();
  const { toast } = useToast();
  const creatorIncomeEnabled = useFeature("creator_income_enabled");
  const [collabReceived, setCollabReceived] = useState<CollabRequest[]>([]);
  const [collabSent, setCollabSent] = useState<CollabRequest[]>([]);
  const [commReceived, setCommReceived] = useState<CommissionRequest[]>([]);
  const [commSent, setCommSent] = useState<CommissionRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [activeTab, setActiveTab] = useState("received-collab");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [cr, cs, cmr, cms] = await Promise.all([
        apiFetch("/api/collaboration/requests/received").then(async r => {
          if (!r.ok) throw new Error("Could not load your collaboration requests. Please try again.");
          return r.json();
        }),
        apiFetch("/api/collaboration/requests/sent").then(async r => {
          if (!r.ok) throw new Error("Could not load your collaboration requests. Please try again.");
          return r.json();
        }),
        creatorIncomeEnabled
          ? apiFetch("/api/services/commissions/received").then(async r => {
              if (!r.ok) throw new Error("Could not load your collaboration requests. Please try again.");
              return r.json();
            })
          : Promise.resolve([]),
        creatorIncomeEnabled
          ? apiFetch("/api/services/commissions/sent").then(async r => {
              if (!r.ok) throw new Error("Could not load your collaboration requests. Please try again.");
              return r.json();
            })
          : Promise.resolve([]),
      ]);
      // API returns a bare array (the panel previously expected
      // { requests: [...] } and always showed zero requests).
      setCollabReceived(Array.isArray(cr) ? cr : Array.isArray(cr?.requests) ? cr.requests : []);
      setCollabSent(Array.isArray(cs) ? cs : Array.isArray(cs?.requests) ? cs.requests : []);
      setCommReceived(Array.isArray(cmr) ? cmr : []);
      setCommSent(Array.isArray(cms) ? cms : []);
    } catch (err) {
      // Error is not empty: show it with a retry instead of
      // "No requests yet" underneath a disappearing toast.
      setLoadError(err instanceof Error ? err.message : "Could not load your collaboration requests. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [creatorIncomeEnabled]);

  useEffect(() => { load(); }, [load]);

  const handleCollabAct = async (id: number, status: "accepted" | "rejected") => {
    try {
      const res = await apiFetch(`/api/collaboration/requests/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) throw new Error(typeof payload?.error === "string" ? payload.error : "Something went wrong. Please try again.");
      setCollabReceived(prev => prev.map(r => r.id === id ? { ...r, status } : r));
      toast({
        title: status === "accepted"
          ? t("workspace.collabAcceptedToast", "Collaboration accepted")
          : t("workspace.collabDeclinedToast", "Collaboration declined"),
        description: status === "accepted"
          ? (payload?.room
              ? t("workspace.collabAcceptedDesc", "Your collaboration room is ready under Workspace, Rooms.")
              : t("workspace.collabAcceptedNoRoomDesc", "Open Workspace, Rooms to create your shared room."))
          : undefined,
      });
    } catch (error) {
      toast({
        title: t("ui.couldNotUpdateCollaborationRequest", "Could not update collaboration request"),
        description: error instanceof Error ? error.message : "Request failed",
        variant: "destructive",
      });
    }
  };

  const handleCommAction = async (id: number, action: string) => {
    if (!creatorIncomeEnabled) return;
    try {
      const res = await apiFetch(`/api/services/commissions/${id}/action`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) throw new Error(typeof payload?.error === "string" ? payload.error : "Something went wrong. Please try again.");
      const apply = (list: CommissionRequest[]) => list.map(r => r.id === id ? { ...r, ...payload } : r);
      setCommReceived(apply);
      setCommSent(apply);
    } catch (error) {
      toast({
        title: t("ui.couldNotUpdateCommission", "Could not update commission"),
        description: error instanceof Error ? error.message : "Request failed",
        variant: "destructive",
      });
    }
  };

  const handleCommRespond = async (id: number, status: string, response: string) => {
    if (!creatorIncomeEnabled) return;
    try {
      const res = await apiFetch(`/api/services/commissions/${id}/respond`, {
        method: "PATCH", body: JSON.stringify({ status, response: response.trim() || undefined }),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(typeof payload?.error === "string" ? payload.error : "Something went wrong. Please try again.");
      }
      setCommReceived(prev => prev.map(r => r.id === id ? { ...r, ...payload } : r));
    } catch (error) {
      toast({
        title: t("ui.couldNotUpdateCommissionRequest", "Could not update commission request"),
        description: error instanceof Error ? error.message : "Request failed",
        variant: "destructive",
      });
    }
  };

  const handleCollabSent = async ({ request }: { duplicate: boolean; request: CollabRequest | null }) => {
    // Refresh the sent list from the server; fall back to the returned
    // request so a refresh failure never hides a successful send.
    try {
      const res = await apiFetch("/api/collaboration/requests/sent");
      const data = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(data)) throw new Error("refresh failed");
      setCollabSent(data);
    } catch {
      if (request) {
        setCollabSent(prev => [request, ...prev.filter(r => r.id !== request.id)]);
      }
    }
    setActiveTab("sent-collab");
  };

  const pendingReceiverIds = new Set(
    collabSent.filter(r => r.status === "pending").map(r => r.receiverId),
  );
  const pendingCollab = collabReceived.filter(r => r.status === "pending").length;
  const pendingComm = commReceived.filter(r => r.status === "pending").length;
  const totalPending = pendingCollab + (creatorIncomeEnabled ? pendingComm : 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:p-6">
        <p className="flex items-center gap-2 text-sm">
          <DoorOpen className="h-4 w-4 text-primary" aria-hidden="true" />
          <span>
            <span className="font-medium">{t("ui.collaborationRooms", "Collaboration rooms")}</span>{" "}
            <span className="text-muted-foreground">{t("ui.sharedBriefMembersTasksAndMessages", ", shared brief, members, tasks and messages for accepted collaborations.")}</span>
          </span>
        </p>
        <Button asChild size="sm" variant="outline" className="min-h-11 w-full sm:w-auto">
          <Link href="/workspace?tab=rooms">{t("ui.openRooms", "Open rooms")}</Link>
        </Button>
      </div>
      <SendCollaborationForm pendingReceiverIds={pendingReceiverIds} onSent={handleCollabSent} />
      {totalPending > 0 && (
        <div className="flex items-center gap-3 p-4 sm:p-5 bg-primary/5 border border-primary/20 rounded-xl text-sm">
          <span className="bg-primary text-primary-foreground rounded-full px-2 py-0.5 text-xs font-bold">{totalPending}</span>
          <span className="text-foreground">{t("ui.pendingRequest", "pending request")}{totalPending !== 1 ? "s" : ""} {t("ui.awaitingYourResponse", "awaiting your response")}</span>
        </div>
      )}

      {loadError && (
        <div className="flex flex-col gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:p-6" role="alert">
          <p className="text-sm text-destructive">{loadError}</p>
          <Button type="button" variant="outline" size="sm" className="min-h-11 w-full sm:w-auto" onClick={() => void load()} disabled={loading}>{t("common.retry", "Retry")}</Button>
        </div>
      )}

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="h-auto flex-wrap gap-1.5 mb-5 p-1.5">
          <TabsTrigger value="received-collab" className="min-h-11 gap-1.5 px-3 text-xs">
            <InboxIcon className="w-3.5 h-3.5" /> {t("ui.receivedCollaborations", "Received collaborations")}
            {pendingCollab > 0 && <span className="bg-primary text-primary-foreground rounded-full px-1.5 py-0.5 text-[10px] font-bold">{pendingCollab}</span>}
          </TabsTrigger>
          <TabsTrigger value="sent-collab" className="min-h-11 gap-1.5 px-3 text-xs">
            <Send className="w-3.5 h-3.5" /> {t("ui.sentCollaborations", "Sent collaborations")}
          </TabsTrigger>
          {creatorIncomeEnabled && <TabsTrigger value="received-comm" className="min-h-11 gap-1.5 px-3 text-xs">
            <Briefcase className="w-3.5 h-3.5" /> {t("ui.receivedCommissions", "Received commissions")}
            {pendingComm > 0 && <span className="bg-primary text-primary-foreground rounded-full px-1.5 py-0.5 text-[10px] font-bold">{pendingComm}</span>}
          </TabsTrigger>}
          {creatorIncomeEnabled && <TabsTrigger value="sent-comm" className="min-h-11 gap-1.5 px-3 text-xs">
            <Send className="w-3.5 h-3.5" /> {t("ui.sentCommissions", "Sent Commissions")}
          </TabsTrigger>}
        </TabsList>

        <TabsContent value="received-collab" className="space-y-4">
          {loading && <p className="text-sm text-muted-foreground py-4">{t("settings.loading", "Loading…")}</p>}
          {!loading && !loadError && collabReceived.length === 0 && (
            <Card className="p-5 text-center sm:p-6">
              <Handshake className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
              <p className="text-sm text-muted-foreground">{t("ui.noCollaborationRequestsYetWhenSomeone", "No collaboration requests yet. When someone asks to work with you, it will appear here.")}</p>
            </Card>
          )}
          {collabReceived.map(r => <CollabCard key={r.id} req={r} mode="received" onAct={handleCollabAct} />)}
        </TabsContent>

        <TabsContent value="sent-collab" className="space-y-4">
          {loading && <p className="text-sm text-muted-foreground py-4">{t("settings.loading", "Loading…")}</p>}
          {!loading && !loadError && collabSent.length === 0 && (
            <Card className="p-5 text-center sm:p-6">
              <Send className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
              <p className="text-sm text-muted-foreground">{t("workspace.collabSentEmpty", "You have not sent any collaboration requests yet. Use the form above to invite someone to work with you.")}</p>
            </Card>
          )}
          {collabSent.map(r => <CollabCard key={r.id} req={r} mode="sent" />)}
        </TabsContent>

        {creatorIncomeEnabled && <TabsContent value="received-comm" className="space-y-4">
          {loading && <p className="text-sm text-muted-foreground py-4">{t("settings.loading", "Loading…")}</p>}
          {!loading && !loadError && commReceived.length === 0 && (
            <Card className="p-5 text-center sm:p-6">
              <Briefcase className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
              <p className="text-sm text-muted-foreground">{t("ui.noCommissionRequestsYetWhenSomeone", "No commission requests yet. When someone commissions your work, it will appear here.")}</p>
            </Card>
          )}
          {commReceived.map(c => <CommissionCard key={c.id} commission={c} mode="received" onRespond={handleCommRespond} onAction={handleCommAction} />)}
        </TabsContent>}

        {creatorIncomeEnabled && <TabsContent value="sent-comm" className="space-y-4">
          {loading && <p className="text-sm text-muted-foreground py-4">{t("settings.loading", "Loading…")}</p>}
          {!loading && !loadError && commSent.length === 0 && (
            <Card className="p-5 text-center sm:p-6">
              <Send className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
              <p className="text-sm text-muted-foreground">{t("ui.youHaveNotSentAnyCommission", "You have not sent any commission requests yet. Browse Services to commission a creator.")}</p>
            </Card>
          )}
          {commSent.map(c => <CommissionCard key={c.id} commission={c} mode="sent" onAction={handleCommAction} />)}
        </TabsContent>}
      </Tabs>
    </div>
  );
}
