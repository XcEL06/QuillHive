import { useEffect, useState } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { MessageSquare, RefreshCw, Send } from "lucide-react";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { AdminOverviewStats } from "./AdminOverviewStats";
import { SupportAttachment } from "@/components/support/SupportAttachment";
import { uploadFile } from "@/lib/uploadFile";
import { Input } from "@/components/ui/input";
import { adminLabel } from "./adminLabels";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import { useT } from "@/lib/i18n";

const CANNED_RESPONSES = [
  { labelKey: "admin.cannedLabel1", textKey: "admin.cannedText1", label: "We are looking into it", text: "Thanks for reporting this, we are looking into it now and will update you here as soon as we have an answer." },
  { labelKey: "admin.cannedLabel2", textKey: "admin.cannedText2", label: "Need more detail", text: "Thanks for getting in touch. Could you share a few more details (what you were doing, any error message, and a screenshot if possible) so we can reproduce this?" },
  { labelKey: "admin.cannedLabel3", textKey: "admin.cannedText3", label: "Payment check", text: "Thanks for flagging this. Please do not pay again yet, we are checking the status of your original payment reference and will confirm here." },
  { labelKey: "admin.cannedLabel4", textKey: "admin.cannedText4", label: "Resolved, reopen if needed", text: "This should now be fixed. If it happens again, reply here and the ticket will reopen automatically." },
];

type Ticket = {
  id: number;
  userId: number;
  subject: string;
  category: string;
  severity: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  username?: string;
  displayName?: string;
  email?: string;
  assignedTo?: number | null;
  ageHours?: number;
  slaHours?: number;
  slaBreached?: boolean;
};

type TicketMessage = { id: number; userId: number; message: string; createdAt: string; senderLabel?: string; fileId?: number | null };

// Mirrors the server transition map (support.logic): the select only
// offers moves the API will accept, so staff never hit a surprise 409.
const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  open: ["open", "pending", "resolved", "closed"],
  pending: ["pending", "open", "resolved", "closed"],
  resolved: ["resolved", "open", "closed"],
  closed: ["closed", "open"],
};
const STATUS_LABELS: Record<string, string> = { open: "Open", pending: "Pending", resolved: "Resolved", closed: "Closed" };
const PAGE_SIZE = 50;

export default function AdminSupport({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [selected, setSelected] = useState<Ticket | null>(null);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  const [messages, setMessages] = useState<TicketMessage[]>([]);
  const [reply, setReply] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [queueFilter, setQueueFilter] = useState<"all" | "dmca" | "appeal" | "open" | "unassigned" | "sla">("all");
  const [replyAttachment, setReplyAttachment] = useState<File | null>(null);
  const [page, setPage] = useState(1);
  const [totalTickets, setTotalTickets] = useState(0);
  const [summary, setSummary] = useState<any>(null);
  const visibleTickets = tickets.filter((ticket) => {
    if (queueFilter === "dmca") return /^DMCA\b/i.test(ticket.subject);
    if (queueFilter === "appeal") return /^Appeal\b/i.test(ticket.subject);
    if (queueFilter === "open") return ticket.status === "open" || ticket.status === "pending";
    if (queueFilter === "unassigned") return !ticket.assignedTo && (ticket.status === "open" || ticket.status === "pending");
    if (queueFilter === "sla") return Boolean(ticket.slaBreached);
    return true;
  });
  const openTickets = tickets.filter((ticket) => ticket.status === "open" || ticket.status === "pending").length;
  const urgentTickets = tickets.filter((ticket) => ticket.severity === "high" || ticket.severity === "urgent").length;

  const loadTickets = async (targetPage = page) => {
    setLoading(true);
    try {
      const data = await fetchAdmin(`/api/support/admin/tickets?limit=${PAGE_SIZE}&offset=${(targetPage - 1) * PAGE_SIZE}`);
      setTickets(data.tickets ?? []);
      setTotalTickets(Number(data.total ?? data.tickets?.length ?? 0));
      setSummary(data.summary ?? null);
    } catch (error: any) {
      toast({ title: t("admin.couldNotLoadSupportTickets", "Could not load support tickets"), description: error.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  const loadThread = async (ticket: Ticket) => {
    try {
      const data = await fetchAdmin(`/api/support/admin/tickets/${ticket.id}/messages`);
      setSelected(ticket);
      setMessages(data.messages ?? []);
    } catch (error: any) {
      toast({ title: t("admin.couldNotLoadTicket", "Could not load ticket"), description: error.message, variant: "destructive" });
    }
  };

  useEffect(() => { void loadTickets(page); }, [page]);

  const sendReply = async () => {
    if (!selected || !reply.trim()) return;
    setSending(true);
    try {
      const fileId = replyAttachment ? (await uploadFile(replyAttachment, "support")).id : undefined;
      const message = await fetchAdmin(`/api/support/admin/tickets/${selected.id}/message`, {
        method: "POST",
        body: JSON.stringify({ message: reply.trim(), ...(fileId ? { fileId } : {}) }),
      });
      setMessages((current) => [...current, message]);
      setReply("");
      setReplyAttachment(null);
      toast({ title: t("admin.replySent", "Reply sent") });
      await loadTickets();
    } catch (error: any) {
      toast({ title: t("admin.couldNotSendReply", "Could not send reply"), description: error.message, variant: "destructive" });
    } finally {
      setSending(false);
    }
  };

  const updateStatus = async (status: string) => {
    if (!selected || status === selected.status) return;
    if (status === "closed" && !window.confirm(t("admin.closeTicketTheCustomerCannotReply", "Close ticket #{{v1}}? The customer cannot reply to a closed ticket; reopening is possible from here.", { v1: selected.id }))) return;
    if (status === "resolved" && !window.confirm(t("admin.markTicketResolvedRepliesArePaused", "Mark ticket #{{v1}} resolved? Replies are paused until it is reopened.", { v1: selected.id }))) return;
    try {
      const updated = await fetchAdmin(`/api/support/admin/tickets/${selected.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
      setSelected((current) => current ? { ...current, status: updated.status, updatedAt: updated.updatedAt } : updated);
      setTickets((current) => current.map((ticket) => ticket.id === updated.id ? { ...ticket, status: updated.status, updatedAt: updated.updatedAt } : ticket));
    } catch (error: any) {
      toast({ title: t("admin.couldNotUpdateTicket", "Could not update ticket"), description: error.message, variant: "destructive" });
    }
  };

  const assignTicket = async (assignedTo: number | null) => {
    if (!selected) return;
    try {
      const updated = await fetchAdmin(`/api/support/admin/tickets/${selected.id}`, { method: "PATCH", body: JSON.stringify({ assignedTo }) });
      setSelected((current) => current ? { ...current, assignedTo: updated.assignedTo } : updated);
      setTickets((current) => current.map((ticket) => ticket.id === updated.id ? { ...ticket, assignedTo: updated.assignedTo } : ticket));
    } catch (error: any) {
      toast({ title: t("admin.couldNotAssignTicket", "Could not assign ticket"), description: error.message, variant: "destructive" });
    }
  };

  return <div className="space-y-4">
    <AdminOverviewStats items={[
      { label: t("admin.totalTickets", "Total tickets"), value: summary?.total ?? totalTickets, detail: t("admin.pageShown", "Page {{v1}} · {{v2}} shown", { v1: page, v2: tickets.length }) },
      { label: t("admin.openInProgress", "Open / in progress"), value: summary?.open ?? openTickets, detail: "All tickets, not just this page" },
      { label: t("admin.highPriorityOpen", "High priority open"), value: summary?.highPriority ?? urgentTickets, detail: "High or urgent severity, still open" },
      { label: t("admin.resolvedClosed", "Resolved / closed"), value: summary?.resolved ?? tickets.filter((ticket) => ticket.status === "resolved" || ticket.status === "closed").length },
      { label: t("admin.sLABreachedOnThisPage", "SLA breached on this page"), value: tickets.filter((ticket) => ticket.slaBreached).length, detail: "Past severity target, this page only" },
      { label: t("admin.unassignedOpen", "Unassigned open"), value: summary?.unassigned ?? tickets.filter((ticket) => !ticket.assignedTo && (ticket.status === "open" || ticket.status === "pending")).length },
    ]} />
    <div className="grid gap-5 lg:grid-cols-[minmax(280px,0.8fr)_minmax(0,1.4fr)]">
    <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
      <div className="flex items-center justify-between border-b border-border/70 px-4 py-3">
        <div><h2 className="font-semibold">{t("admin.supportInbox", "Support inbox")}</h2><p className="text-xs text-muted-foreground">{t("admin.includesPublicContactAppealAndDMCA", "Includes public contact, appeal, and DMCA tickets")}</p><div className="mt-2 flex flex-wrap gap-1">{([["all", "All"], ["open", "Open"], ["unassigned", "Unassigned"], ["sla", "SLA breached"], ["dmca", "DMCA"], ["appeal", "Appeals"]] as const).map(([key, label]) => <Button key={key} size="sm" variant={queueFilter === key ? "default" : "outline"} className="h-7" onClick={() => setQueueFilter(key)}>{label}</Button>)}</div></div>
        <Button variant="outline" size="sm" className="h-8 shrink-0 px-2.5 text-xs" onClick={() => void loadTickets()} aria-label={t("admin.refreshSupportTickets", "Refresh support tickets")} title={t("admin.refreshSupportTickets", "Refresh support tickets")}><RefreshCw className="me-1 h-3.5 w-3.5" aria-hidden="true" />{t("ui.refresh", "Refresh")}</Button>
      </div>
      {loading ? <div className="p-5 text-sm text-muted-foreground">{t("admin.loadingTickets", "Loading tickets...")}</div> : visibleTickets.length === 0 ? <div className="p-8 text-center text-sm text-muted-foreground">{t("admin.noSupportTicketsInThisQueue", "No support tickets in this queue on this page.")}</div> : <div className="divide-y divide-border/60">{visibleTickets.map((ticket) => <button key={ticket.id} type="button" aria-pressed={selected?.id === ticket.id} aria-label={`${ticket.subject} · ${adminLabel(ticket.status)}`} title={ticket.subject} onClick={() => void loadThread(ticket)} className={`w-full px-4 py-3 text-start hover:bg-muted/50 ${selected?.id === ticket.id ? "bg-primary/5" : ""}`}><div className="flex items-start justify-between gap-3"><span className="truncate text-sm font-medium">{ticket.subject}</span><Badge variant={ticket.status === "closed" || ticket.status === "resolved" ? "secondary" : "default"} className="shrink-0 text-[10px]">{adminLabel(ticket.status)}</Badge></div><p className="mt-1 truncate text-xs text-muted-foreground">{ticket.displayName || ticket.username || ticket.email || t("admin.user2", "User #{{v1}}", { v1: ticket.userId })} · {adminLabel(ticket.category)}</p><p className="mt-1 text-[10px] text-muted-foreground">{t("library.updatedOn", "Updated")} <Timestamp value={ticket.updatedAt} mode="datetime" />{typeof ticket.ageHours === "number" ? ` · ${ticket.ageHours}h old` : ""}{ticket.assignedTo ? ` · assigned #${ticket.assignedTo}` : t("admin.unassigned", "· unassigned")}</p>{ticket.slaBreached ? <Badge variant="destructive" className="mt-1 text-[10px]">{t("admin.sLABreached", "SLA breached (")}{ticket.slaHours}{t("admin.hTarget", "h target)")}</Badge> : null}</button>)}</div>}
      <div className="flex items-center justify-between gap-3 border-t border-border/60 px-4 py-3">
        <p className="text-xs text-muted-foreground">{t("ui.page", "Page")} {page} {t("ui.of", "of")} {Math.max(1, Math.ceil(totalTickets / PAGE_SIZE))} · {totalTickets}  {t("admin.ticketsQueueFiltersApplyToThis", "tickets · queue filters apply to this page")}</p>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => setPage((current) => current - 1)}>{t("common.previous", "Previous")}</Button>
          <Button variant="outline" size="sm" disabled={page * PAGE_SIZE >= totalTickets || loading} onClick={() => setPage((current) => current + 1)}>{t("common.next", "Next")}</Button>
        </div>
      </div>
    </section>
    <section className="rounded-xl border border-border/70 bg-background shadow-sm">
      {!selected ? <div className="flex min-h-80 flex-col items-center justify-center p-8 text-center text-muted-foreground"><MessageSquare className="mb-3 h-8 w-8" /><p className="text-sm">{t("admin.selectATicketToReadAnd", "Select a ticket to read and reply.")}</p></div> : <><div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-4"><div><h2 className="font-semibold">{selected.subject}</h2><p className="text-xs text-muted-foreground">{selected.displayName || selected.username || selected.email || t("admin.user2", "User #{{v1}}", { v1: selected.userId })} · {adminLabel(selected.severity)}  {t("admin.severity", "severity ·")} <button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: selected.userId })}>{t("ui.inspectAccount", "Inspect account")}</button></p></div><div className="flex items-center gap-2">{selected.assignedTo === currentUser.id
                ? <Button size="sm" variant="outline" onClick={() => void assignTicket(null)}>{t("admin.unassignMe", "Unassign me")}</Button>
                : <><Button size="sm" variant="outline" onClick={() => void assignTicket(currentUser.id)}>{selected.assignedTo ? t("admin.takeOver", "Take over (#{{v1}})", { v1: selected.assignedTo }) : t("admin.assignToMe", "Assign to me")}</Button>{selected.assignedTo ? <Button size="sm" variant="ghost" onClick={() => setInspectTarget({ kind: "user", id: selected.assignedTo! })}>{t("admin.inspectAssignee", "Inspect assignee")}</Button> : null}</>}<Select value={selected.status} onValueChange={(value) => void updateStatus(value)}><SelectTrigger className="w-32"><SelectValue /></SelectTrigger><SelectContent>{(ALLOWED_TRANSITIONS[selected.status] ?? [selected.status]).map((status) => <SelectItem key={status} value={status}>{STATUS_LABELS[status] ?? adminLabel(status)}</SelectItem>)}</SelectContent></Select></div></div><div className="max-h-[28rem] space-y-3 overflow-y-auto p-5">{messages.map((item) => <div key={item.id} className={`rounded-lg border p-3 ${item.userId === selected.userId ? "bg-muted/40" : "border-primary/20 bg-primary/5"}`}><p className="whitespace-pre-wrap text-sm">{item.message}</p>{item.fileId ? <div><SupportAttachment fileId={item.fileId} /></div> : null}<p className="mt-2 text-[10px] text-muted-foreground">{item.senderLabel || (item.userId === selected.userId ? "Customer" : "QuillHive Support")} · <Timestamp value={item.createdAt} mode="datetime" /></p></div>)}</div><div className="border-t border-border/70 p-4">{selected.status === "closed" || selected.status === "resolved" ? <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-muted-foreground">{t("admin.thisTicketIs", "This ticket is")} {adminLabel(selected.status).toLowerCase()}{t("admin.reopenItBeforeReplyingRepliesTo", ". Reopen it before replying, replies to")} {adminLabel(selected.status).toLowerCase()}  {t("admin.ticketsAreRejected", "tickets are rejected.")}</p><Button size="sm" variant="outline" onClick={() => void updateStatus("open")}>{t("ui.reopenTicket", "Reopen ticket")}</Button></div> : <><div className="mb-3 flex flex-wrap gap-1">{CANNED_RESPONSES.map((canned) => <Button key={canned.label} size="sm" variant="outline" className="h-7" onClick={() => setReply(t(canned.textKey, canned.text))}>{t(canned.labelKey, canned.label)}</Button>)}</div><Textarea value={reply} onChange={(event) => setReply(event.target.value)} placeholder={t("admin.replyToThisTicket", "Reply to this ticket...")} maxLength={5000} rows={4} /><div className="mt-3 flex items-center justify-between gap-3"><Input type="file" className="max-w-xs" onChange={(event) => setReplyAttachment(event.target.files?.[0] ?? null)} /><Button size="sm" onClick={() => void sendReply()} disabled={sending || !reply.trim()}><Send className="me-2 h-4 w-4" />{sending ? t("legal.contact.sending", "Sending...") : t("admin.sendReply", "Send reply")}</Button></div></>}</div></>}
    </section>
    </div>
    <AdminInspectDrawer target={inspectTarget} onClose={() => setInspectTarget(null)} token={token} toast={toast} currentUser={currentUser} />
  </div>;
}