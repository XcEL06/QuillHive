import { useEffect, useState } from "react";
import { BackButton } from "@/components/ui/BackButton";
import { apiFetch } from "@/lib/api";
import { Timestamp } from '@/lib/postTimestamp';
import { AppLayout } from "@/components/layout/AppLayout";
import { useI18n, useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import toast from "react-hot-toast";
import { uploadFile } from "@/lib/uploadFile";
import { SupportAttachment } from "@/components/support/SupportAttachment";

const FAQ = [
  { get q() { return useI18n.getState().t("ui.howDoIResetMyPassword", "How do I reset my password?"); }, get a() { return useI18n.getState().t("ui.useForgotPasswordOnTheSign", "Use “Forgot password” on the sign-in page. The reset link is emailed to your account address."); } },
  { get q() { return useI18n.getState().t("ui.whyWasMyPostRemovedOr", "Why was my post removed or limited?"); }, get a() { return useI18n.getState().t("ui.postsThatBreakTheCommunityGuidelines", "Posts that break the Community Guidelines can be hidden or distribution-limited. Open an “abuse” or “account” ticket here and we will explain the decision."); } },
  { get q() { return useI18n.getState().t("ui.howDoIAppealABan", "How do I appeal a ban or warning?"); }, get a() { return useI18n.getState().t("ui.signedInUsersCanOpenAn", "Signed-in users can open an “account” ticket below. If you cannot sign in, use the public appeal form linked from the Contact page."); } },
  { get q() { return useI18n.getState().t("ui.boostOrAdPaymentDidNot", "Boost or ad payment did not activate, what now?"); }, get a() { return useI18n.getState().t("ui.openABillingTicketWithThe", "Open a “billing” ticket with the payment reference. Do not pay again until support confirms the first payment's status."); } },
  { get q() { return useI18n.getState().t("ui.howLongDoesSupportTake", "How long does support take?"); }, get a() { return useI18n.getState().t("ui.urgentTicketsAreTargetedWithin4", "Urgent tickets are targeted within 4 hours, high within a day, normal within 3 days. You will get an in-app and email notification when we reply."); } },
];

export default function SupportHub() {
  const t = useT();
  const [tickets, setTickets] = useState<any[]>([]);
  const [selectedTicket, setSelectedTicket] = useState<any | null>(null);
  const [ticketMessages, setTicketMessages] = useState<any[]>([]);
  const [ticketReply, setTicketReply] = useState("");
  const [sendingReply, setSendingReply] = useState(false);
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [category, setCategory] = useState("general");
  const [severity, setSeverity] = useState("normal");
  const [mutedWords, setMutedWords] = useState("");
  const [contentFilter, setContentFilter] = useState("standard");
  const [attachment, setAttachment] = useState<File | null>(null);
  const [replyAttachment, setReplyAttachment] = useState<File | null>(null);

  const authHeaders = () => {
    const token = localStorage.getItem("qh_token");
    return { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  };

  const loadTickets = async () => {
    const res = await apiFetch("/api/support/tickets", { headers: authHeaders() });
    const data = await res.json();
    if (res.ok) setTickets(data.tickets || []);
  };

  useEffect(() => {
    loadTickets();
    apiFetch("/api/support/safety", { headers: authHeaders() })
      .then(res => res.json())
      .then(data => {
        setMutedWords((data.mutedWords || []).join(", "));
        setContentFilter(data.contentFilter || "standard");
      })
      .catch(() => undefined);
  }, []);

  const setTicketStatus = async (status: "open" | "closed") => {
    if (!selectedTicket) return;
    const res = await apiFetch(`/api/support/tickets/${selectedTicket.id}/status`, {
      method: "PATCH", headers: authHeaders(), body: JSON.stringify({ status }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { toast.error(data.error || "Could not update ticket"); return; }
    setSelectedTicket(data.ticket);
    toast.success(status === "closed" ? "Ticket closed" : "Ticket reopened");
    void loadTickets();
  };

  const createTicket = async () => {
    let fileId: number | undefined;
    if (attachment) {
      try {
        fileId = (await uploadFile(attachment, "support")).id;
      } catch (error: any) {
        toast.error(error.message || "Attachment upload failed");
        return;
      }
    }
    const res = await apiFetch("/api/support/tickets", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ subject, message, category, severity, ...(fileId ? { fileId } : {}) }),
    });
    const data = await res.json();
    if (!res.ok) {
      toast.error(data.error || "Could not create ticket");
      return;
    }
    setSubject("");
    setMessage("");
    setAttachment(null);
    toast.success(t("ui.supportTicketCreated", "Support ticket created"));
    loadTickets();
  };

  const openTicket = async (ticket: any) => {
    const res = await apiFetch(`/api/support/tickets/${ticket.id}/messages`, { headers: authHeaders() });
    const data = await res.json();
    if (!res.ok) { toast.error(data.error || "Could not load ticket"); return; }
    setSelectedTicket(data.ticket);
    setTicketMessages(data.messages || []);
  };

  const replyToTicket = async () => {
    if (!selectedTicket || !ticketReply.trim()) return;
    setSendingReply(true);
    try {
      let fileId: number | undefined;
      if (replyAttachment) fileId = (await uploadFile(replyAttachment, "support")).id;
      const res = await apiFetch(`/api/support/tickets/${selectedTicket.id}/message`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ message: ticketReply.trim(), ...(fileId ? { fileId } : {}) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not send reply");
      setTicketMessages((current) => [...current, data]);
      setTicketReply("");
      setReplyAttachment(null);
      await loadTickets();
    } catch (error: any) {
      toast.error(error.message || "Could not send reply");
    } finally { setSendingReply(false); }
  };

  const saveSafety = async () => {
    const res = await apiFetch("/api/support/safety", {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify({
        mutedWords: mutedWords.split(",").map(word => word.trim()).filter(Boolean),
        contentFilter,
      }),
    });
    if (res.ok) toast.success(t("ui.safetyPreferencesSaved", "Safety preferences saved"));
    else toast.error(t("ui.couldNotSaveSafetyPreferences", "Could not save safety preferences"));
  };

  return (
    <AppLayout>
      <div className="max-w-5xl mx-auto space-y-6">
        <BackButton fallback="/settings" />
        <div>
          <h1 className="text-2xl font-bold leading-tight sm:text-3xl">{t("support.title", "Support Hub")}</h1>
          <p className="text-muted-foreground">{t("support.subtitle", "Get help, report issues, and manage safety preferences.")}</p>
        </div>
        <div className="grid lg:grid-cols-2 gap-6">
          <Card className="rounded-2xl">
            <CardHeader>
              <CardTitle>{t("ui.createTicket", "Create ticket")}</CardTitle>
            </CardHeader>
            <CardContent>
              <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (subject && message) void createTicket(); }}>
              <div>
                <Label htmlFor="support-subject">{t("legal.contact.subject", "Subject")}</Label>
                <Input id="support-subject" className="rounded-xl mt-1.5" value={subject} onChange={e => setSubject(e.target.value)} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>{t("groups.category", "Category")}</Label>
                  <Select value={category} onValueChange={setCategory}>
                    <SelectTrigger className="rounded-xl mt-1.5"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="general">{t("ui.general", "General")}</SelectItem>
                      <SelectItem value="bug">{t("ui.bug", "Bug")}</SelectItem>
                      <SelectItem value="abuse">{t("ui.abuse", "Abuse")}</SelectItem>
                      <SelectItem value="account">{t("settings.account", "Account")}</SelectItem>
                      <SelectItem value="upload">{t("nav.upload", "Upload")}</SelectItem>
                      <SelectItem value="billing">{t("ui.billing", "Billing")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>{t("ui.severity", "Severity")}</Label>
                  <Select value={severity} onValueChange={setSeverity}>
                    <SelectTrigger className="rounded-xl mt-1.5"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="low">{t("notifications.low", "Low")}</SelectItem>
                      <SelectItem value="normal">{t("trust.normal", "Normal")}</SelectItem>
                      <SelectItem value="high">{t("notifications.high", "High")}</SelectItem>
                      <SelectItem value="urgent">{t("notifications.urgent", "Urgent")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div>
                <Label>{t("profile.message", "Message")}</Label>
                <Textarea className="rounded-xl mt-1.5 min-h-32" value={message} onChange={e => setMessage(e.target.value)} />
              </div>
              <div>
                <Label>{t("ui.privateAttachmentOptional", "Private attachment (optional)")}</Label>
                <Input type="file" className="rounded-xl mt-1.5" onChange={e => setAttachment(e.target.files?.[0] ?? null)} />
                <p className="mt-1 text-xs text-muted-foreground">{t("ui.onlyYouAndQuillHiveSupportCan", "Only you and QuillHive support can open support attachments.")}</p>
              </div>
              <Button type="submit" className="rounded-xl" disabled={!subject || !message}>{t("ui.submitTicket", "Submit Ticket")}</Button>
              </form>
            </CardContent>
          </Card>
          <Card className="rounded-2xl">
            <CardHeader>
              <CardTitle>{t("ui.safetyCenter", "Safety Center")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label>{t("ui.mutedWords", "Muted words")}</Label>
                <Textarea className="rounded-xl mt-1.5" value={mutedWords} onChange={e => setMutedWords(e.target.value)} placeholder={t("ui.separateWordsWithCommas", "Separate words with commas")} />
              </div>
              <div>
                <Label>{t("ui.contentFilter", "Content filter")}</Label>
                <Select value={contentFilter} onValueChange={setContentFilter}>
                  <SelectTrigger className="rounded-xl mt-1.5"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="off">{t("ui.off", "Off")}</SelectItem>
                    <SelectItem value="standard">{t("ui.standard", "Standard")}</SelectItem>
                    <SelectItem value="strict">{t("ui.strict", "Strict")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button variant="secondary" className="rounded-xl" onClick={saveSafety}>{t("ui.saveSafetyPreferences", "Save Safety Preferences")}</Button>
            </CardContent>
          </Card>
        </div>
        <Card className="rounded-2xl">
          <CardHeader>
            <CardTitle>{t("ui.frequentlyAskedQuestions", "Frequently asked questions")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {FAQ.map(item => (
              <details key={item.q} className="rounded-xl border border-border/60 p-3">
                <summary className="cursor-pointer text-sm font-medium">{item.q}</summary>
                <p className="mt-2 text-sm text-muted-foreground">{item.a}</p>
              </details>
            ))}
          </CardContent>
        </Card>
        <Card className="rounded-2xl">
          <CardHeader>
            <CardTitle>{t("ui.yourTickets", "Your tickets")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {tickets.length === 0 && <p className="text-sm text-muted-foreground">{t("ui.noSupportTicketsYet", "No support tickets yet.")}</p>}
            {tickets.map(ticket => (
              <button key={ticket.id} onClick={() => void openTicket(ticket)} className="flex w-full items-center justify-between rounded-xl border border-border/60 p-4 text-start hover:bg-muted/40">
                <div>
                  <p className="font-medium">{ticket.subject}</p>
                  <p className="text-xs text-muted-foreground">{ticket.category} • <Timestamp value={ticket.createdAt} mode="datetime" /></p>
                </div>
                <Badge>{ticket.status}</Badge>
              </button>
            ))}
          </CardContent>
        </Card>
        {selectedTicket && <Card className="rounded-2xl">
          <CardHeader><CardTitle>{selectedTicket.subject}</CardTitle><p className="text-xs text-muted-foreground">{t("ui.status", "Status:")} {selectedTicket.status}</p></CardHeader>
          <CardContent className="space-y-3">
            {ticketMessages.map(item => <div key={item.id} className="rounded-xl border border-border/60 p-3"><p className="whitespace-pre-wrap text-sm">{item.message}</p>{item.fileId ? <div><SupportAttachment fileId={item.fileId} /></div> : null}<p className="mt-2 text-xs text-muted-foreground">{item.senderLabel || (item.userId === selectedTicket.userId ? t("ui.you", "You") : "QuillHive Support")} · <Timestamp value={item.createdAt} mode="datetime" /></p></div>)}
            {selectedTicket.status === "closed"
              ? <div className="space-y-3">
                  <p className="text-sm text-muted-foreground">{t("ui.thisTicketIsClosedReopenIt", "This ticket is closed. Reopen it if you still need help with the same issue.")}</p>
                  <Button variant="outline" onClick={() => void setTicketStatus("open")}>{t("ui.reopenTicket", "Reopen ticket")}</Button>
                </div>
              : <>
                  <Textarea value={ticketReply} onChange={event => setTicketReply(event.target.value)} placeholder={t("ui.replyToSupport", "Reply to support...")} rows={3} />
                  <Input type="file" className="rounded-xl" onChange={e => setReplyAttachment(e.target.files?.[0] ?? null)} />
                  <div className="flex flex-wrap gap-2">
                    <Button onClick={() => void replyToTicket()} disabled={sendingReply || !ticketReply.trim()}>{t("ui.sendReply", "Send Reply")}</Button>
                    <Button variant="outline" onClick={() => void setTicketStatus("closed")}>{t("ui.closeTicket", "Close ticket")}</Button>
                  </div>
                </>}
          </CardContent>
        </Card>}
      </div>
    </AppLayout>
  );
}