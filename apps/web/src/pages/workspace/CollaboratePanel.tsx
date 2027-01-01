import { useEffect, useState, useCallback } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { Link } from "wouter";
import { apiFetch } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { useFeature } from "@/lib/features";
import {
  Handshake, Check, X, Inbox as InboxIcon, Send, Briefcase,
  DollarSign, Calendar, MessageSquare, ChevronDown, ChevronUp, Loader2,
  Clock, CheckCircle2, XCircle, AlertCircle, RefreshCw, DoorOpen,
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
    <Card className="p-4">
      <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <Avatar className="h-8 w-8">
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

      {req.message && <p className="text-sm text-muted-foreground line-clamp-3 mb-3">{req.message}</p>}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground"><Timestamp value={req.createdAt} mode="date" /></p>
        <div className="flex flex-wrap items-center gap-2">
          {req.status === "accepted" && (
            <Link href={`/messages?userId=${mode === "received" ? req.senderId : req.receiverId}`}>
              <Button size="sm" variant="outline" className="h-7 text-xs gap-1">
                <MessageSquare className="w-3 h-3" /> {t("profile.message", "Message")}
              </Button>
            </Link>
          )}
          {mode === "received" && req.status === "pending" && onAct && (
            <>
              <Button size="sm" variant="outline" className="h-7 text-xs gap-1 text-red-600 hover:text-red-600" onClick={() => handleAct("rejected")} disabled={acting}>
                {acting ? <Loader2 className="w-3 h-3 animate-spin" /> : <X className="w-3 h-3" />} {t("messages.decline", "Decline")}
              </Button>
              <Button size="sm" className="h-7 text-xs gap-1 bg-emerald-600 hover:bg-emerald-700" onClick={() => handleAct("accepted")} disabled={acting}>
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
      <div className="p-4">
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
            <div className="flex items-center gap-3 mt-1.5 flex-wrap">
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
          className="mt-3 w-full text-left text-xs text-muted-foreground flex items-center gap-1 hover:text-foreground transition-colors"
          onClick={() => setExpanded(v => !v)}
        >
          {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          {expanded ? t("ui.hideDetails", "Hide details") : t("ui.showDetails", "Show details")}
        </button>
      </div>

      {expanded && (
        <div className="px-4 pb-4 border-t border-border pt-3 space-y-3">
          <div>
            <p className="text-xs font-medium text-muted-foreground mb-1">{t("ui.projectBrief", "Project Brief")}</p>
            <div className="bg-muted/40 rounded-xl p-3 text-sm text-foreground whitespace-pre-wrap leading-relaxed">{commission.description}</div>
          </div>

          {commission.creatorResponse && (
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-1 flex items-center gap-1">
                <MessageSquare className="w-3 h-3" /> {t("ui.response", "Response")}
              </p>
              <div className={`rounded-xl p-3 text-sm whitespace-pre-wrap border ${COMMISSION_STATUS[commission.status]?.cls ?? "bg-muted/40 border-border"}`}>
                {commission.creatorResponse}
              </div>
            </div>
          )}

          {onAction && (
            <div className="flex flex-wrap gap-2">
              {mode === "sent" && commission.status === "counter_offered" && (
                <>
                  <Button size="sm" className="text-xs bg-emerald-600 hover:bg-emerald-700" onClick={() => void onAction(commission.id, "accepted")}>{t("ui.acceptCounterOffer", "Accept counter-offer")}</Button>
                  <Button size="sm" variant="destructive" className="text-xs" onClick={() => void onAction(commission.id, "declined")}>{t("ui.declineCounterOffer", "Decline counter-offer")}</Button>
                </>
              )}
              {mode === "received" && commission.status === "accepted" && (
                <Button size="sm" className="text-xs" onClick={() => void onAction(commission.id, "delivered")}>{t("ui.markDelivered", "Mark delivered")}</Button>
              )}
              {mode === "sent" && commission.status === "delivered" && (
                <>
                  <Button size="sm" className="text-xs bg-emerald-600 hover:bg-emerald-700" onClick={() => void onAction(commission.id, "completed")}>{t("ui.markCompleteReleasePendingEarnings", "Mark complete & release pending earnings")}</Button>
                  <span className="w-full text-xs text-muted-foreground">{t("ui.noThirdPartyEscrowIsHeld", "No third-party escrow is held. Completing moves the creator's earnings from pending to available in QuillHive's ledger; payout is then processed manually.")}</span>
                  <Button size="sm" variant="outline" className="text-xs" onClick={() => void onAction(commission.id, "accepted")}>{t("ui.requestRevisions", "Request revisions")}</Button>
                </>
              )}
              {["pending", "counter_offered", "accepted"].includes(commission.status) && (
                <Button size="sm" variant="outline" className="text-xs" onClick={() => void onAction(commission.id, "cancelled")}>{t("common.cancel", "Cancel")}</Button>
              )}
            </div>
          )}
          {canRespond && (
            <div className="space-y-2">
              {responding && (
                <Textarea
                  value={respText}
                  onChange={e => setRespText(e.target.value)}
                  placeholder={t("ui.optionalMessage", "Optional message…")}
                  rows={3}
                  className="text-sm"
                />
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" className="text-xs gap-1" onClick={() => setResponding(v => !v)}>
                  {responding ? <ChevronUp className="w-3 h-3" /> : <MessageSquare className="w-3 h-3" />}
                  {responding ? t("common.cancel", "Cancel") : t("ui.addResponse_1a8e79", "Add response")}
                </Button>
                <Button size="sm" variant="destructive" className="text-xs gap-1" onClick={() => handleAct("declined")} disabled={acting}>
                  {acting ? <Loader2 className="w-3 h-3 animate-spin" /> : <X className="w-3 h-3" />} {t("messages.decline", "Decline")}
                </Button>
                <Button size="sm" className="text-xs gap-1 bg-emerald-600 hover:bg-emerald-700" onClick={() => handleAct("accepted")} disabled={acting}>
                  {acting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />} {t("messages.accept", "Accept")}
                </Button>
                <Button size="sm" variant="outline" className="text-xs gap-1" disabled={acting} onClick={() => {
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

  const pendingCollab = collabReceived.filter(r => r.status === "pending").length;
  const pendingComm = commReceived.filter(r => r.status === "pending").length;
  const totalPending = pendingCollab + (creatorIncomeEnabled ? pendingComm : 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card p-3">
        <p className="flex items-center gap-2 text-sm">
          <DoorOpen className="h-4 w-4 text-primary" aria-hidden="true" />
          <span>
            <span className="font-medium">{t("ui.collaborationRooms", "Collaboration rooms")}</span>{" "}
            <span className="text-muted-foreground">{t("ui.sharedBriefMembersTasksAndMessages", "— shared brief, members, tasks and messages for accepted collaborations.")}</span>
          </span>
        </p>
        <Button asChild size="sm" variant="outline" className="min-h-11">
          <Link href="/workspace?tab=rooms">{t("ui.openRooms", "Open rooms")}</Link>
        </Button>
      </div>
      {totalPending > 0 && (
        <div className="flex items-center gap-2 p-3 bg-primary/5 border border-primary/20 rounded-xl text-sm">
          <span className="bg-primary text-primary-foreground rounded-full px-2 py-0.5 text-xs font-bold">{totalPending}</span>
          <span className="text-foreground">{t("ui.pendingRequest", "pending request")}{totalPending !== 1 ? "s" : ""} {t("ui.awaitingYourResponse", "awaiting your response")}</span>
        </div>
      )}

      {loadError && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4" role="alert">
          <p className="text-sm text-destructive">{loadError}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={loading}>{t("common.retry", "Retry")}</Button>
        </div>
      )}

      <Tabs defaultValue="received-collab">
        <TabsList className="h-auto flex-wrap gap-1 mb-4">
          <TabsTrigger value="received-collab" className="gap-1.5 text-xs">
            <InboxIcon className="w-3.5 h-3.5" /> {t("ui.receivedCollaborations", "Received collaborations")}
            {pendingCollab > 0 && <span className="bg-primary text-primary-foreground rounded-full px-1.5 py-0.5 text-[10px] font-bold">{pendingCollab}</span>}
          </TabsTrigger>
          <TabsTrigger value="sent-collab" className="gap-1.5 text-xs">
            <Send className="w-3.5 h-3.5" /> {t("ui.sentCollaborations", "Sent collaborations")}
          </TabsTrigger>
          {creatorIncomeEnabled && <TabsTrigger value="received-comm" className="gap-1.5 text-xs">
            <Briefcase className="w-3.5 h-3.5" /> {t("ui.receivedCommissions", "Received commissions")}
            {pendingComm > 0 && <span className="bg-primary text-primary-foreground rounded-full px-1.5 py-0.5 text-[10px] font-bold">{pendingComm}</span>}
          </TabsTrigger>}
          {creatorIncomeEnabled && <TabsTrigger value="sent-comm" className="gap-1.5 text-xs">
            <Send className="w-3.5 h-3.5" /> {t("ui.sentCommissions", "Sent Commissions")}
          </TabsTrigger>}
        </TabsList>

        <TabsContent value="received-collab" className="space-y-3">
          {loading && <p className="text-sm text-muted-foreground py-4">{t("settings.loading", "Loading…")}</p>}
          {!loading && !loadError && collabReceived.length === 0 && (
            <Card className="p-6 text-center">
              <Handshake className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
              <p className="text-sm text-muted-foreground">{t("ui.noCollaborationRequestsYetWhenSomeone", "No collaboration requests yet. When someone asks to work with you, it will appear here.")}</p>
            </Card>
          )}
          {collabReceived.map(r => <CollabCard key={r.id} req={r} mode="received" onAct={handleCollabAct} />)}
        </TabsContent>

        <TabsContent value="sent-collab" className="space-y-3">
          {loading && <p className="text-sm text-muted-foreground py-4">{t("settings.loading", "Loading…")}</p>}
          {!loading && !loadError && collabSent.length === 0 && (
            <Card className="p-6 text-center">
              <Send className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
              <p className="text-sm text-muted-foreground">{t("ui.youHaveNotSentAnyCollaboration", "You have not sent any collaboration requests yet. Find someone in Find Talent and invite them to work with you.")}</p>
            </Card>
          )}
          {collabSent.map(r => <CollabCard key={r.id} req={r} mode="sent" />)}
        </TabsContent>

        {creatorIncomeEnabled && <TabsContent value="received-comm" className="space-y-3">
          {loading && <p className="text-sm text-muted-foreground py-4">{t("settings.loading", "Loading…")}</p>}
          {!loading && !loadError && commReceived.length === 0 && (
            <Card className="p-6 text-center">
              <Briefcase className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
              <p className="text-sm text-muted-foreground">{t("ui.noCommissionRequestsYetWhenSomeone", "No commission requests yet. When someone commissions your work, it will appear here.")}</p>
            </Card>
          )}
          {commReceived.map(c => <CommissionCard key={c.id} commission={c} mode="received" onRespond={handleCommRespond} onAction={handleCommAction} />)}
        </TabsContent>}

        {creatorIncomeEnabled && <TabsContent value="sent-comm" className="space-y-3">
          {loading && <p className="text-sm text-muted-foreground py-4">{t("settings.loading", "Loading…")}</p>}
          {!loading && !loadError && commSent.length === 0 && (
            <Card className="p-6 text-center">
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
