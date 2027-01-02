import { Component, useCallback, useEffect, useState, type ReactNode } from "react";
import {
  Activity, ArrowLeft, BadgeCheck, Ban, ChevronRight, Eye, EyeOff, FileText, Flag,
  Globe, Lock, Mail, MapPin, MessageSquare, RotateCcw, ShieldAlert, ShieldCheck,
  Trash2, User, Users, Zap, type LucideIcon,
} from "lucide-react";
import { Timestamp } from "@/lib/postTimestamp";
import { safeHtml } from "@/lib/sanitize";
import { mediaUrl } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { accountStatusLabel, adminLabel, postStatusLabel } from "./adminLabels";
import type { AdminProps } from "./types";
import { useT } from "@/lib/i18n";

export type InspectTarget =
  | { kind: "user" | "post"; id: number }
  // Group/opportunity have no dedicated inspect endpoint; the drawer
  // re-reads the existing admin list endpoint and falls back to the
  // record snapshot the list already loaded, so viewing them never
  // leaves Admin either.
  | { kind: "group" | "opportunity"; id: number; snapshot?: Record<string, any> };

/**
 * Map an admin-log / report target reference to an in-Admin inspection,
 * or null when the target has no inspectable record (settings, flags,
 * private messages, ...). Private-message targets are deliberately
 * excluded: message bodies are never shown in Admin.
 */
export function inspectTargetForReference(targetType: string | null | undefined, targetId: number | null | undefined): InspectTarget | null {
  if (!targetId || !Number.isInteger(targetId) || targetId <= 0) return null;
  switch ((targetType ?? "").toLowerCase()) {
    case "user": return { kind: "user", id: targetId };
    case "post": return { kind: "post", id: targetId };
    case "group": return { kind: "group", id: targetId };
    case "job":
    case "opportunity": return { kind: "opportunity", id: targetId };
    default: return null;
  }
}


/**
 * Normalise inspect payloads across API versions. Older API builds
 * returned the record directly (or under profile/job/opportunity)
 * instead of { user } / { post } / { record }; rendering those raw
 * crashed the drawer reading .title of undefined. Returns null when
 * the payload has no usable record, so the drawer shows a human
 * error with retry instead of a TypeError dialog.
 */
export function normalizeInspectData(kind: InspectTarget["kind"], raw: any): any | null {
  if (!raw || typeof raw !== "object") return null;
  if (kind === "user") {
    const user = raw.user ?? raw.profile ?? (raw.username || raw.email || raw.displayName ? raw : null);
    if (!user || typeof user !== "object") return null;
    return {
      ...raw,
      user,
      trustScore: raw.trustScore ?? raw.trust ?? {},
      activity: raw.activity ?? {},
      posts: Array.isArray(raw.posts) ? raw.posts : [],
      reportsAgainst: Array.isArray(raw.reportsAgainst) ? raw.reportsAgainst : [],
      strikes: Array.isArray(raw.strikes) ? raw.strikes : [],
    };
  }
  if (kind === "post") {
    const post = raw.post ?? (raw.title !== undefined || raw.content !== undefined || raw.type !== undefined || raw.excerpt !== undefined ? raw : null);
    if (!post || typeof post !== "object") return null;
    return {
      ...raw,
      post,
      engagement: raw.engagement ?? {},
      reports: Array.isArray(raw.reports) ? raw.reports : [],
      comments: Array.isArray(raw.comments) ? raw.comments : [],
    };
  }
  const record = raw.record ?? raw.group ?? raw.job ?? raw.opportunity ??
    (raw.name !== undefined || raw.title !== undefined || raw.slug !== undefined ? raw : null);
  if (!record || typeof record !== "object") return null;
  return { record };
}

/** Drawer-local boundary: a render fault shows retry here, never blanks Admin. */
class DrawerErrorBoundary extends Component<
  { resetKey: string; fallbackTitle: string; retryLabel: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="rounded-xl border border-destructive/40 bg-card p-3 text-sm" role="alert">
        <p className="font-medium">{this.props.fallbackTitle}</p>
        <Button variant="outline" size="sm" className="mt-2.5 h-8 min-h-0 px-2.5 text-xs"
          onClick={() => this.setState({ failed: false })}>
          {this.props.retryLabel}
        </Button>
      </div>
    );
  }
}

interface Props extends AdminProps {
  target: InspectTarget | null;
  onClose: () => void;
  /** Called after an action inside the drawer so the list behind refreshes. */
  onChanged?: () => void;
}

/**
 * Inline inspection drawer: profile, posts, activity, trust, account
 * status and the existing moderation actions for any user, plus full
 * post/content detail, without leaving Admin. Private messages are
 * never fetched or shown here.
 */
export default function AdminInspectDrawer({ target, onClose, onChanged, token, toast, currentUser }: Props) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [stack, setStack] = useState<InspectTarget[]>([]);
  const [data, setData] = useState<any | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [restrictDays, setRestrictDays] = useState<1 | 7 | 30>(7);
  const [busy, setBusy] = useState<string | null>(null);

  const current = stack[stack.length - 1] ?? null;

  useEffect(() => {
    setStack(target ? [target] : []);
    setReason("");
  }, [target]);

  const load = useCallback(async (item: InspectTarget) => {
    setLoading(true);
    setError(null);
    try {
      if (item.kind === "group" || item.kind === "opportunity") {
        // No dedicated inspect endpoint: re-read the admin list the
        // caller already uses and pick this record out of it. If that
        // read fails (or the record aged off the list) the snapshot
        // from the list row still renders, so inspection never breaks
        // into a trip out of Admin.
        const listPath = item.kind === "group" ? "/api/admin/groups" : "/api/admin/jobs";
        const listKey = item.kind === "group" ? "groups" : "jobs";
        try {
          const list = await fetchAdmin(listPath);
          const fresh = (Array.isArray(list?.[listKey]) ? list[listKey] : []).find((row: any) => row.id === item.id);
          if (fresh) { setData(normalizeInspectData(item.kind, { record: fresh })); return; }
          if (!item.snapshot) throw new Error("This record is no longer in the latest admin list.");
        } catch (err) {
          if (!item.snapshot) throw err;
        }
        const normalized = normalizeInspectData(item.kind, { record: item.snapshot });
        if (!normalized) throw new Error("This record could not be read. The API may need redeploying.");
        setData(normalized);
        return;
      }
      const raw = await fetchAdmin(`/api/admin/${item.kind === "user" ? "users" : "posts"}/${item.id}/inspect`);
      const normalized = normalizeInspectData(item.kind, raw);
      if (!normalized) throw new Error("The server returned inspection details in an unexpected format. The API may need redeploying to match this Admin.");
      setData(normalized);
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : "Could not load inspection details");
    } finally {
      setLoading(false);
    }
  }, [fetchAdmin]);

  useEffect(() => {
    if (current) void load(current);
    else setData(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.kind, current?.id, load]);

  const push = (item: InspectTarget) => { setReason(""); setStack((s) => [...s, item]); };
  const back = () => { setReason(""); setStack((s) => s.slice(0, -1)); };

  // Links inside post evidence must not navigate staff out of Admin:
  // in-app user/post/group/opportunity links open in this drawer,
  // other in-app paths are stopped, and only genuinely external
  // destinations open (in a new tab, keeping Admin where it was).
  const handleContentLinkClick = (event: React.MouseEvent) => {
    const anchor = (event.target as HTMLElement).closest("a");
    const href = anchor?.getAttribute("href");
    if (!href) return;
    if (/^(mailto:|tel:)/i.test(href)) return;
    let url: URL;
    try { url = new URL(href, window.location.origin); } catch { event.preventDefault(); return; }
    if (url.origin !== window.location.origin) {
      event.preventDefault();
      window.open(url.href, "_blank", "noopener,noreferrer");
      return;
    }
    event.preventDefault();
    const path = url.pathname;
    const postMatch = path.match(/^\/post\/(\d+)\/?$/);
    if (postMatch) { push({ kind: "post", id: Number(postMatch[1]) }); return; }
    const opportunityMatch = path.match(/^\/(?:opportunities|jobs)\/(\d+)\/?$/);
    if (opportunityMatch) { push({ kind: "opportunity", id: Number(opportunityMatch[1]) }); return; }
    const profileMatch = path.match(/^\/(?:profile|u)\/([^/]+)\/?$/);
    if (profileMatch) {
      const username = decodeURIComponent(profileMatch[1]);
      void fetchAdmin(`/api/admin/users?q=${encodeURIComponent(username)}&limit=30`)
        .then((data) => {
          const rows = Array.isArray(data?.users) ? data.users : Array.isArray(data) ? data : [];
          const match = rows.find((row: any) => String(row.username ?? "").toLowerCase() === username.toLowerCase());
          if (match) push({ kind: "user", id: match.id });
          else toast({ title: t("admin.couldNotOpenThatProfileIn", "Could not open that profile in Admin"), description: t("admin.wasNotFoundInTheAdmin", "@{{v1}} was not found in the admin user list.", { v1: username }), variant: "destructive" });
        })
        .catch((err) => toast({ title: t("admin.couldNotOpenThatProfileIn", "Could not open that profile in Admin"), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }));
      return;
    }
    const groupMatch = path.match(/^\/g\/([^/]+)(?:\/members)?\/?$/);
    if (groupMatch) {
      const slug = decodeURIComponent(groupMatch[1]);
      void fetchAdmin("/api/admin/groups")
        .then((data) => {
          const rows = Array.isArray(data?.groups) ? data.groups : [];
          const match = rows.find((row: any) => row.slug === slug);
          if (match) push({ kind: "group", id: match.id, snapshot: match });
          else toast({ title: t("admin.couldNotOpenThatGroupIn", "Could not open that group in Admin"), description: t("admin.itIsNotInTheLatest", "It is not in the latest admin group list."), variant: "destructive" });
        })
        .catch((err) => toast({ title: t("admin.couldNotOpenThatGroupIn", "Could not open that group in Admin"), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }));
      return;
    }
    toast({ title: t("admin.thatLinkStaysClosedInAdmin", "That link stays closed in Admin"), description: t("admin.inAppLinksInPostEvidence", "In-app links in post evidence open inside this drawer; this one has no admin inspection view.") });
  };

  const act = async (key: string, run: () => Promise<unknown>, successTitle: string) => {
    setBusy(key);
    try {
      await run();
      toast({ title: successTitle });
      setReason("");
      if (current) await load(current);
      onChanged?.();
    } catch (err) {
      toast({ title: t("ui.actionFailed", "Action failed"), description: err instanceof Error ? err.message : "Request failed", variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const isAdmin = currentUser.role === "admin" || currentUser.role === "super_admin";
  const isSuper = currentUser.role === "super_admin";

  return (
    <Sheet open={!!target} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <SheetHeader className="border-b border-border/70 px-3 py-2.5 pe-11 text-start">
          <div className="flex items-center gap-1.5">
            {stack.length > 1 && (
              <Button variant="ghost" size="sm" className="h-7 min-h-0 w-7 shrink-0 px-0" onClick={back} aria-label={t("ui.backToPreviousInspection", "Back to previous inspection")} title={t("ui.backToPreviousInspection", "Back to previous inspection")}>
                <ArrowLeft />
              </Button>
            )}
            <div className="min-w-0">
              <SheetTitle className="truncate text-[15px] leading-tight">
                {current?.kind === "post" ? t("ui.inspectPost", "Inspect post")
                  : current?.kind === "group" ? t("ui.inspectGroup", "Inspect group")
                  : current?.kind === "opportunity" ? t("ui.inspectOpportunity", "Inspect opportunity")
                  : t("ui.inspectUser", "Inspect user")}
              </SheetTitle>
              <SheetDescription className="text-[11px] leading-tight">
                {current?.kind === "group" || current?.kind === "opportunity"
                  ? t("ui.insideAdminOnlyStayInConsole", "Inside Admin only, you stay in the console. Private messages are never shown.")
                  : t("ui.insideAdminOnlyThisViewIs", "Inside Admin only, this view is audit-logged. Private messages are never shown.")}
              </SheetDescription>
            </div>
          </div>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto bg-muted/40 px-3 py-3">
          <DrawerErrorBoundary
            resetKey={`${current?.kind ?? "none"}-${current?.id ?? 0}-${loading ? "loading" : "ready"}`}
            fallbackTitle={t("admin.inspectRenderFailed", "This inspection could not be displayed. Admin is still open.")}
            retryLabel={t("common.tryAgain", "Try again")}
          >
          {loading && (
            <div className="space-y-2.5" aria-label={t("ui.loadingInspection", "Loading inspection")}>
              <div className="h-36 animate-pulse rounded-xl bg-muted" />
              <div className="h-14 animate-pulse rounded-xl bg-muted" />
              <div className="h-28 animate-pulse rounded-xl bg-muted" />
            </div>
          )}
          {!loading && error && (
            <div className="rounded-xl border border-destructive/40 bg-card p-3 text-sm">
              <p className="font-medium">{t("ui.couldNotLoadThis", "Could not load this")} {current?.kind ?? t("ui.record", "record")}</p>
              <p className="mt-1 break-words text-xs text-muted-foreground">{error}</p>
              {current && <Button variant="outline" size="sm" className={compactBtn + " mt-2.5"} onClick={() => void load(current)}>{t("common.tryAgain", "Try again")}</Button>}
            </div>
          )}
          {!loading && !error && data && current?.kind === "user" && (
            <UserInspect
              key={`user-${current.id}`}
              data={data}
              currentUser={currentUser}
              isAdmin={isAdmin}
              isSuper={isSuper}
              busy={busy}
              reason={reason}
              setReason={setReason}
              restrictDays={restrictDays}
              setRestrictDays={setRestrictDays}
              act={act}
              fetchAdmin={fetchAdmin}
              onInspectPost={(id) => push({ kind: "post", id })}
              onInspectTarget={push}
            />
          )}
          {!loading && !error && data && current?.kind === "post" && (
            <PostInspect
              key={`post-${current.id}`}
              data={data}
              isAdmin={isAdmin}
              busy={busy}
              act={act}
              fetchAdmin={fetchAdmin}
              onInspectUser={(id) => push({ kind: "user", id })}
              onInspectGroup={(id) => push({ kind: "group", id })}
              onContentLinkClick={handleContentLinkClick}
              onDeleted={onClose}
            />
          )}
          {!loading && !error && data?.record && current?.kind === "group" && (
            <GroupInspect record={data.record} onInspectUser={(id) => push({ kind: "user", id })} />
          )}
          {!loading && !error && data?.record && current?.kind === "opportunity" && (
            <OpportunityInspect record={data.record} onInspectUser={(id) => push({ kind: "user", id })} />
          )}
          </DrawerErrorBoundary>
        </div>
      </SheetContent>
    </Sheet>
  );
}

// Compact controls: small padding, no oversized surround.
const compactBtn = "h-8 min-h-0 gap-1.5 px-2.5 text-xs";
const pillClass = "px-1.5 py-px text-[10px] font-medium leading-4";

function Pill({ variant, children }: { variant?: "default" | "secondary" | "destructive" | "outline"; children: React.ReactNode }) {
  return <Badge variant={variant} className={pillClass}>{children}</Badge>;
}

function Section({ icon: Icon, title, description, count, danger, children }: {
  icon?: LucideIcon;
  title: string;
  description?: string;
  count?: number;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className={`rounded-xl border bg-card p-3 shadow-sm ${danger ? "border-destructive/30" : "border-border/70"}`}>
      <div className="mb-2 flex items-start gap-2">
        {Icon && (
          <span className={`mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${danger ? "bg-destructive/10 text-destructive" : "bg-primary/10 text-primary"}`}>
            <Icon className="h-3.5 w-3.5" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-1.5 text-[13px] font-semibold leading-tight">
            <span className="truncate">{title}</span>
            {typeof count === "number" && (
              <span className="shrink-0 rounded-full bg-muted px-1.5 py-px text-[10px] font-semibold tabular-nums text-muted-foreground">{count}</span>
            )}
          </h3>
          {description && <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{description}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-[13px] leading-snug">{children}</dd>
    </div>
  );
}

function FactGrid({ children }: { children: React.ReactNode }) {
  return <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 min-[420px]:grid-cols-3">{children}</dl>;
}

function KpiStrip({ items }: { items: { label: string; value: number | string; alert?: boolean }[] }) {
  return (
    <dl className="grid grid-cols-4 gap-px overflow-hidden rounded-xl border border-border/70 bg-border/60 shadow-sm">
      {items.map((item) => (
        <div key={item.label} className="min-w-0 bg-card px-2 py-2 text-center">
          <dd className={`truncate text-[15px] font-bold leading-tight tabular-nums ${item.alert ? "text-destructive" : ""}`}>
            {typeof item.value === "number" ? item.value.toLocaleString() : item.value}
          </dd>
          <dt className="truncate text-[10px] leading-tight text-muted-foreground">{item.label}</dt>
        </div>
      ))}
    </dl>
  );
}

function CountGrid({ items }: { items: [string, number][] }) {
  return (
    <dl className="grid grid-cols-4 gap-px overflow-hidden rounded-lg border border-border/60 bg-border/50">
      {items.map(([label, value]) => (
        <div key={label} className="min-w-0 bg-muted/30 px-2 py-1.5 text-center">
          <dd className="truncate text-sm font-semibold leading-tight tabular-nums">{Number(value ?? 0).toLocaleString()}</dd>
          <dt className="text-[10px] leading-tight text-muted-foreground">{label}</dt>
        </div>
      ))}
    </dl>
  );
}

function TabBar<T extends string>({ tabs, active, onChange, label }: {
  tabs: { key: T; label: string; count?: number }[];
  active: T;
  onChange: (key: T) => void;
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-0.5 rounded-lg border border-border/70 bg-card p-0.5 shadow-sm">
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          aria-selected={active === tab.key}
          onClick={() => onChange(tab.key)}
          className={`flex h-7 min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-1 text-xs font-medium transition-colors ${
            active === tab.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
          }`}
        >
          <span className="truncate">{tab.label}</span>
          {typeof tab.count === "number" && (
            <span className={`shrink-0 rounded-full px-1 text-[10px] font-semibold tabular-nums ${active === tab.key ? "bg-primary-foreground/20" : "bg-muted"}`}>{tab.count}</span>
          )}
        </button>
      ))}
    </div>
  );
}

function Avatar({ url, name, size = "h-14 w-14 text-lg" }: { url?: string | null; name?: string | null; size?: string }) {
  if (url) return <img src={mediaUrl(url)} alt="" className={`${size} shrink-0 rounded-full object-cover`} />;
  return (
    <span className={`flex ${size} shrink-0 items-center justify-center rounded-full bg-primary/10 font-semibold text-primary`}>
      {(name || "?").trim()[0]?.toUpperCase() || "?"}
    </span>
  );
}

function EmptyNote({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-dashed border-border px-3 py-2.5 text-center text-xs text-muted-foreground">{children}</p>;
}

function TrustMeter({ score }: { score: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(score) || 0)));
  const bar = clamped < 40 ? "bg-destructive" : clamped < 70 ? "bg-amber-500" : "bg-emerald-500";
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${clamped} / 100`}>
      <div className={`h-full rounded-full ${bar}`} style={{ width: `${Math.max(2, clamped)}%` }} />
    </div>
  );
}

type ActFn = (key: string, run: () => Promise<unknown>, successTitle: string) => Promise<void>;

function GroupInspect({ record: rawGroup, onInspectUser }: { record: any; onInspectUser: (id: number) => void }) {
  const t = useT();
  const group = rawGroup ?? {};
  const rules = Array.isArray(group.rules) ? group.rules.filter(Boolean) : [];
  return (
    <div className="space-y-2.5">
      <div className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-sm">
        <div className="h-12 bg-gradient-to-r from-violet-600/80 via-primary/70 to-amber-500/70" />
        <div className="px-3 pb-3">
          <span className="-mt-6 flex h-12 w-12 items-center justify-center rounded-xl bg-card text-primary ring-2 ring-card">
            <Users className="h-6 w-6" />
          </span>
          <p className="mt-1.5 break-words text-base font-semibold leading-tight">{group.name || t("admin.group2", "Group #{{v1}}", { v1: group.id })}</p>
          <p className="mt-0.5 break-all text-xs text-muted-foreground">{group.slug ? `/${group.slug}` : ""}  {t("admin.group", "· group #")}{group.id}</p>
          <div className="mt-2 flex flex-wrap gap-1">
            <Pill variant={group.isDeleted || group.isArchived ? "destructive" : "secondary"}>
              {group.isDeleted ? t("ui.deleted", "Deleted") : group.isArchived ? t("ui.archived", "Archived") : t("settings.activeStatus", "Active")}
            </Pill>
            <Pill variant="outline">{adminLabel(group.type)}</Pill>
            {group.privacy && <Pill variant="outline">{adminLabel(group.privacy)}</Pill>}
            {group.isVerified && <Pill variant="secondary">{t("ui.verified", "Verified")}</Pill>}
            {group.isPromoted && <Pill variant="secondary">{t("ui.promoted", "Promoted")}</Pill>}
          </div>
          {group.creatorId && (
            <Button variant="outline" size="sm" className={compactBtn + " mt-2.5"} onClick={() => onInspectUser(group.creatorId)}>
              <User />{t("ui.inspectCreator", "Inspect creator")} (#{group.creatorId})
            </Button>
          )}
        </div>
      </div>
      {typeof group.memberCount === "number" && (
        <KpiStrip items={[
          { label: t("groups.members", "Members"), value: group.memberCount },
          { label: t("ui.rules", "Rules"), value: rules.length },
          { label: t("ui.tags", "Tags"), value: Array.isArray(group.tags) ? group.tags.length : 0 },
          { label: t("ui.status", "Status"), value: group.isDeleted ? t("ui.deleted", "Deleted") : group.isArchived ? t("ui.archived", "Archived") : t("settings.activeStatus", "Active") },
        ]} />
      )}
      {group.description && (
        <Section icon={FileText} title={t("ui.description", "Description")}>
          <p className="whitespace-pre-wrap break-words text-[13px] leading-snug text-muted-foreground">{group.description}</p>
        </Section>
      )}
      <Section icon={Users} title={t("ui.groupDetails", "Group details")} description={t("ui.groupDetailsHint", "As loaded from the admin group list. Verify and promote controls stay on the Groups list behind this drawer.")}>
        <FactGrid>
          {group.category && <Fact label={t("ui.category", "Category")}>{adminLabel(group.category)}</Fact>}
          {typeof group.memberCount === "number" && <Fact label={t("groups.members", "Members")}>{group.memberCount.toLocaleString()}</Fact>}
          {group.createdAt && <Fact label={t("ui.created", "Created")}><Timestamp value={group.createdAt} mode="datetime" /></Fact>}
          {group.promotedUntil && <Fact label={t("ui.promotedUntil", "Promoted until")}><Timestamp value={group.promotedUntil} mode="datetime" /></Fact>}
          <Fact label={t("ui.posting", "Posting")}>{group.isAnnouncementOnly ? t("ui.announcementsOnly", "Announcements only") : t("ui.membersCanPost", "Members can post")}</Fact>
          <Fact label={t("ui.joinApproval", "Join approval")}>{group.requireApprovalAll ? t("ui.allJoinsNeedApproval", "All joins need approval") : group.requireApprovalFirstThree ? t("ui.firstThreeJoinsNeedApproval", "First three joins need approval") : t("ui.noApprovalNeeded", "No approval needed")}</Fact>
          {Array.isArray(group.tags) && group.tags.length > 0 && <Fact label={t("ui.tags", "Tags")}>{group.tags.join(", ")}</Fact>}
        </FactGrid>
      </Section>
      {rules.length > 0 && (
        <Section icon={ShieldCheck} title={t("ui.rules", "Rules")} count={rules.length}>
          <ul className="list-disc space-y-1 ps-5 text-[13px] leading-snug text-muted-foreground">
            {rules.map((rule: string, index: number) => <li key={index} className="break-words">{rule}</li>)}
          </ul>
        </Section>
      )}
    </div>
  );
}

function OpportunityInspect({ record: rawOpportunity, onInspectUser }: { record: any; onInspectUser: (id: number) => void }) {
  const t = useT();
  const opportunity = rawOpportunity ?? {};
  const skills = (() => {
    try {
      const parsed = typeof opportunity.skills === "string" ? JSON.parse(opportunity.skills) : opportunity.skills;
      return Array.isArray(parsed) ? parsed.filter(Boolean) : [];
    } catch { return []; }
  })();
  const budget = opportunity.budgetMin != null || opportunity.budgetMax != null
    ? `${opportunity.budgetCurrency ? `${opportunity.budgetCurrency} ` : ""}${opportunity.budgetMin ?? "-"} to ${opportunity.budgetMax ?? "-"}${opportunity.budgetPeriod ? ` / ${opportunity.budgetPeriod}` : ""}`
    : opportunity.budget != null ? String(opportunity.budget) : null;
  return (
    <div className="space-y-2.5">
      <div className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-sm">
        <div className="h-12 bg-gradient-to-r from-violet-600/80 via-primary/70 to-amber-500/70" />
        <div className="px-3 pb-3">
          <span className="-mt-6 flex h-12 w-12 items-center justify-center rounded-xl bg-card text-primary ring-2 ring-card">
            <Zap className="h-6 w-6" />
          </span>
          <p className="mt-1.5 break-words text-base font-semibold leading-tight">{opportunity?.title || t("admin.opportunity", "Opportunity #{{v1}}", { v1: opportunity.id })}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("ui.opportunityNumber", "Opportunity")} #{opportunity.id}</p>
          <div className="mt-2 flex flex-wrap gap-1">
            <Pill variant={opportunity.isApproved && opportunity.isActive ? "secondary" : "destructive"}>
              {adminLabel(opportunity.moderationStatus || (opportunity.isApproved ? "approved" : "pending"))}
            </Pill>
            <Pill variant="outline">{adminLabel(opportunity.type)}</Pill>
            {!opportunity.isActive && <Pill variant="outline">{t("ui.closed", "Closed")}</Pill>}
            {opportunity.isFeatured && <Pill variant="secondary">{t("levels.featured", "Featured")}</Pill>}
          </div>
          {opportunity.authorId && (
            <Button variant="outline" size="sm" className={compactBtn + " mt-2.5"} onClick={() => onInspectUser(opportunity.authorId)}>
              <User />{t("ui.inspectCreator", "Inspect creator")} (#{opportunity.authorId})
            </Button>
          )}
        </div>
      </div>
      <KpiStrip items={[
        { label: t("ui.views", "Views"), value: typeof opportunity.viewCount === "number" ? opportunity.viewCount : "-" },
        { label: t("ui.clicks", "Clicks"), value: typeof opportunity.clickCount === "number" ? opportunity.clickCount : "-" },
        { label: t("ui.skills", "Skills"), value: skills.length },
        { label: t("ui.budget", "Budget"), value: budget ?? "-" },
      ]} />
      <Section icon={FileText} title={t("ui.fullDescriptionEvidence", "Full description (evidence)")} description={t("ui.fullDescriptionEvidenceHint", "Exact listing text as stored. Approve, reject and feature controls stay on the Opportunities list behind this drawer.")}>
        <p className="whitespace-pre-wrap break-words text-[13px] leading-snug">{opportunity.description || t("ui.noDescription", "No description.")}</p>
      </Section>
      <Section icon={Activity} title={t("ui.listingDetails", "Listing details")}>
        <FactGrid>
          {opportunity.companyName && <Fact label={t("ui.company", "Company")}>{opportunity.companyName}</Fact>}
          {opportunity.category && <Fact label={t("ui.category", "Category")}>{adminLabel(opportunity.category)}</Fact>}
          <Fact label={t("cv.location", "Location")}>{opportunity.remote ? t("ui.remote", "Remote") : opportunity.location || t("ui.onSite", "On site")}</Fact>
          {opportunity.compensation && <Fact label={t("ui.compensation", "Compensation")}>{opportunity.compensation}</Fact>}
          {budget && <Fact label={t("ui.budget", "Budget")}>{budget}</Fact>}
          {opportunity.feeDetails && <Fact label={t("ui.feeDetails", "Fee details")}>{opportunity.feeDetails}</Fact>}
          {skills.length > 0 && <Fact label={t("ui.skills", "Skills")}>{skills.join(", ")}</Fact>}
          {opportunity.createdAt && <Fact label={t("ui.posted", "Posted")}><Timestamp value={opportunity.createdAt} mode="datetime" /></Fact>}
          {opportunity.expiresAt && <Fact label={t("ui.expires", "Expires")}><Timestamp value={opportunity.expiresAt} mode="datetime" /></Fact>}
          {opportunity.featuredUntil && <Fact label={t("ui.featuredUntil", "Featured until")}><Timestamp value={opportunity.featuredUntil} mode="datetime" /></Fact>}
          {typeof opportunity.viewCount === "number" && <Fact label={t("ui.views", "Views")}>{opportunity.viewCount.toLocaleString()}</Fact>}
          {typeof opportunity.clickCount === "number" && <Fact label={t("ui.clicks", "Clicks")}>{opportunity.clickCount.toLocaleString()}</Fact>}
          {/* Apply destinations are evidence text here, not links out of Admin. */}
          {opportunity.applyUrl && <Fact label={t("ui.applyUrl", "Apply URL")}>{opportunity.applyUrl}</Fact>}
          {opportunity.applyEmail && <Fact label={t("ui.applyEmail", "Apply email")}>{opportunity.applyEmail}</Fact>}
        </FactGrid>
      </Section>
    </div>
  );
}

function UserInspect({ data, currentUser, isAdmin, isSuper, busy, reason, setReason, restrictDays, setRestrictDays, act, fetchAdmin, onInspectPost, onInspectTarget }: {
  data: any;
  currentUser: AdminProps["currentUser"];
  isAdmin: boolean;
  isSuper: boolean;
  busy: string | null;
  reason: string;
  setReason: (value: string) => void;
  restrictDays: 1 | 7 | 30;
  setRestrictDays: (value: 1 | 7 | 30) => void;
  act: ActFn;
  fetchAdmin: ReturnType<typeof useAdminFetch>;
  onInspectPost: (id: number) => void;
  onInspectTarget: (target: InspectTarget) => void;
}) {
  const t = useT();
  const [tab, setTab] = useState<"overview" | "posts" | "safety" | "actions">("overview");
  const user = data?.user ?? {};
  const trust = data.trustScore ?? {};
  const activity = data.activity ?? {};
  const protectedAccount = user.id === currentUser.id || user.role === "super_admin"
    || (user.role === "admin" && !isSuper) || user.isOfficialAccount;
  const reasonOk = (min: number) => reason.trim().length >= min;
  const trustScore = Math.round(Number(trust.uti) || 0);
  const statusDot = user.isDeleted || (user.isBanned && !user.bannedUntil)
    ? "bg-destructive" : user.isBanned ? "bg-amber-500" : "bg-emerald-500";
  const safetyCount = (data.reportsAgainst?.length ?? 0) + (data.strikes?.length ?? 0);

  return (
    <div className="space-y-2.5">
      {/* Identity card */}
      <div className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-sm">
        {user.coverUrl
          ? <img src={mediaUrl(user.coverUrl)} alt="" className="h-16 w-full object-cover" />
          : <div className="h-14 bg-gradient-to-r from-violet-600/80 via-primary/70 to-amber-500/70" />}
        <div className="px-3 pb-3">
          <div className="flex items-end gap-2.5">
            <span className="relative -mt-7 shrink-0">
              <span className="block rounded-full ring-2 ring-card">
                <Avatar url={user.avatarUrl} name={user.displayName || user.username} />
              </span>
              <span className={`absolute bottom-0.5 end-0.5 h-3.5 w-3.5 rounded-full ring-2 ring-card ${statusDot}`} aria-label={accountStatusLabel(user)} />
            </span>
            <div className="min-w-0 flex-1 pb-0.5">
              <p className="flex items-center gap-1 break-words text-base font-semibold leading-tight">
                <span className="min-w-0 break-words">{user.displayName || t("ui.unnamedUser", "Unnamed user")}</span>
                {user.isOfficialAccount && <BadgeCheck className="h-4 w-4 shrink-0 text-primary" aria-label={t("ui.officialAccount", "Official account")} />}
              </p>
              <p className="break-all text-xs leading-tight text-muted-foreground">@{user.username} · #{user.id}</p>
            </div>
            <div className="shrink-0 pb-0.5 text-end">
              <p className="text-base font-bold leading-tight tabular-nums">{trustScore}<span className="text-[11px] font-medium text-muted-foreground">/100</span></p>
              <p className="text-[10px] leading-tight text-muted-foreground">{t("ui.trustScore", "Trust score")}</p>
            </div>
          </div>

          <div className="mt-2 flex flex-wrap gap-1">
            <Pill variant={user.isBanned || user.isDeleted ? "destructive" : "secondary"}>{accountStatusLabel(user)}</Pill>
            <Pill variant="outline">{adminLabel(user.role)}</Pill>
            <Pill variant="outline">{adminLabel(trust.creatorLevel, "New Voice")}</Pill>
            <Pill variant="outline">{adminLabel(trust.tier)}</Pill>
            {user.isOfficialAccount && <Pill variant="secondary">{t("ui.officialAccount", "Official account")}</Pill>}
            {user.isAi && <Pill variant="outline">{t("trust.aiAccount", "AI account")}</Pill>}
            {user.isPremium && <Pill variant="outline">{t("nav.premium", "Premium")}</Pill>}
            {user.isFeatured && <Pill variant="outline">{t("levels.featured", "Featured")}</Pill>}
            {protectedAccount && <Pill variant="outline"><Lock className="me-0.5 h-3 w-3" />{t("ui.protectedAccount", "Protected")}</Pill>}
          </div>

          {(user.headline || user.bio) && (
            <div className="mt-2">
              {user.headline && <p className="text-[13px] font-medium leading-snug">{user.headline}</p>}
              {user.bio && <p className="mt-0.5 whitespace-pre-wrap break-words text-[13px] leading-snug text-muted-foreground">{user.bio}</p>}
            </div>
          )}

          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span className="inline-flex min-w-0 items-center gap-1"><Mail className="h-3 w-3 shrink-0" /><span className="break-all">{user.email}</span></span>
            {(user.location || user.country) && (
              <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3 shrink-0" />{[user.location, user.country].filter(Boolean).join(", ")}</span>
            )}
            {user.website && (
              <span className="inline-flex min-w-0 items-center gap-1"><Globe className="h-3 w-3 shrink-0" /><span className="break-all">{user.website}</span></span>
            )}
          </div>

          <div className="mt-2.5">
            <TrustMeter score={trustScore} />
            <p className="mt-1 flex flex-wrap justify-between gap-x-2 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1"><ShieldCheck className="h-3 w-3" />{adminLabel(trust.creatorLevel, "New Voice")} · {adminLabel(trust.tier)}</span>
              <span>{t("ui.reachMultiplier", "Reach multiplier")} {Number(user.reachMultiplier ?? 1).toFixed(2)}×</span>
            </p>
          </div>
        </div>
      </div>

      {user.isBanned && user.banReason && (
        <p className="rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2 text-[13px] leading-snug">
          <span className="font-medium">{t("ui.banReason", "Ban reason:")} </span>{user.banReason}
        </p>
      )}

      <KpiStrip items={[
        { label: t("profile.followers", "Followers"), value: Number(activity.followers ?? 0) },
        { label: t("profile.following", "Following"), value: Number(activity.following ?? 0) },
        { label: t("ui.posts", "Posts"), value: Number(activity.publishedPosts ?? 0) },
        { label: t("ui.likes", "Likes"), value: Number(activity.likesReceived ?? 0) },
      ]} />

      <TabBar
        label={t("ui.inspectUserSections", "User inspection sections")}
        active={tab}
        onChange={setTab}
        tabs={[
          { key: "overview", label: t("ui.overview", "Overview") },
          { key: "posts", label: t("ui.posts", "Posts"), count: data.posts?.length ?? 0 },
          { key: "safety", label: t("ui.safety", "Safety"), count: safetyCount },
          { key: "actions", label: t("ui.actions", "Actions") },
        ]}
      />

      {tab === "overview" && (
        <>
          <Section icon={User} title={t("settings.account", "Account")} description={t("ui.statusContactAndProfileSettingsOn", "Status, contact and profile settings on record.")}>
            <FactGrid>
              <Fact label={t("groups.joined", "Joined")}><Timestamp value={user.createdAt} mode="datetime" /></Fact>
              <Fact label={t("ui.emailVerified", "Email verified")}>{user.emailVerified ? t("ui.yes", "Yes") : t("ui.no", "No")}</Fact>
              <Fact label={t("ui.profileVisibility", "Profile visibility")}>{adminLabel(user.profileVisibility)}</Fact>
              <Fact label={t("auth.language", "Language")}>{adminLabel(user.lang)}</Fact>
              <Fact label={t("ui.level", "Level")}>{adminLabel(trust.creatorLevel, "New Voice")}</Fact>
              <Fact label={t("trust.tier", "Tier")}>{adminLabel(trust.tier)}</Fact>
              {(user.location || user.country) && <Fact label={t("cv.location", "Location")}>{[user.location, user.country].filter(Boolean).join(", ")}</Fact>}
              {user.website && <Fact label={t("settings.website", "Website")}>{user.website}</Fact>}
              {user.isBanned && <Fact label={t("ui.restrictionEnds", "Restriction ends")}>{user.bannedUntil ? <Timestamp value={user.bannedUntil} mode="datetime" /> : t("ui.noExpiryPermanent", "No expiry (permanent)")}</Fact>}
              {user.isDeleted && user.deletedAt && <Fact label={t("ui.deleted", "Deleted")}><Timestamp value={user.deletedAt} mode="datetime" /></Fact>}
            </FactGrid>
          </Section>

          <Section icon={Activity} title={t("ui.activitySummary", "Activity summary")} description={t("ui.activitySummaryHint", "Counts across the platform. Private messages are not counted or shown.")}>
            <CountGrid items={[
              [t("ui.drafts", "Drafts"), activity.draftPosts],
              [t("ui.comments", "Comments"), activity.commentsMade],
              [t("ui.groupsJoined", "Groups joined"), activity.groupsJoined],
              [t("ui.likesGiven", "Likes given"), activity.likesGiven],
              [t("ui.reportsFiled", "Reports filed"), activity.reportsFiled],
              [t("ui.reportsAgainst", "Reports against"), activity.reportsAgainst],
              [t("ui.strikes", "Strikes"), activity.strikes],
              [t("ui.deletedPosts", "Deleted posts"), activity.deletedPosts],
            ]} />
            <p className="mt-2 text-[11px] text-muted-foreground">
              {activity.lastPostAt ? <>{t("ui.lastPost", "Last post")} <Timestamp value={activity.lastPostAt} mode="datetime" /></> : t("ui.noPostsYet", "No posts yet")}
              {activity.lastCommentAt ? <> · {t("ui.lastComment", "last comment")} <Timestamp value={activity.lastCommentAt} mode="datetime" /></> : ""}
            </p>
          </Section>
        </>
      )}

      {tab === "posts" && (
        <Section icon={FileText} title={t("ui.recentPosts", "Recent posts")} count={data.posts?.length ?? 0} description={t("ui.recentPostsHint", "Latest 20, newest first. Open one to inspect it here.")}>
          {data.posts?.length ? (
            <ul className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border/70">
              {data.posts.map((post: any) => (
                <li key={post.id}>
                  <button type="button" onClick={() => onInspectPost(post.id)} className="flex w-full items-center gap-2 px-2.5 py-2 text-start hover:bg-muted/40">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium leading-tight">{post?.title || post.excerpt || `${adminLabel(post.type)} #${post.id}`}</span>
                      <span className="block text-[11px] leading-tight text-muted-foreground">{adminLabel(post.type)} · <Timestamp value={post.createdAt} mode="datetime" /></span>
                    </span>
                    <Pill variant="outline">{postStatusLabel(post)}</Pill>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground rtl:rotate-180" />
                  </button>
                </li>
              ))}
            </ul>
          ) : <EmptyNote>{t("ui.noPosts", "No posts.")}</EmptyNote>}
        </Section>
      )}

      {tab === "safety" && (
        <>
          <Section icon={Flag} title={t("ui.reportsAgainstThisAccount", "Reports against this account")} count={data.reportsAgainst?.length ?? 0}>
            {data.reportsAgainst?.length ? (
              <ul className="space-y-1.5">
                {data.reportsAgainst.map((report: any) => (
                  <li key={report.id} className="rounded-lg bg-muted/40 px-2.5 py-2">
                    <p className="break-words text-[13px] leading-snug">{report.reason}</p>
                    <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
                      {adminLabel(report.targetType)} · {adminLabel(report.category)} · {adminLabel(report.priority)} {t("ui.priority", "priority")} · {adminLabel(report.status)} · <Timestamp value={report.createdAt} mode="datetime" />
                    </p>
                    {(report.targetType === "post" || (report.targetType === "group" && isAdmin)) && (
                      <Button variant="outline" size="sm" className={compactBtn + " mt-1.5 h-7"} onClick={() => onInspectTarget({ kind: report.targetType, id: report.targetId })}>
                        {t("ui.inspectReported", "Inspect reported")} {report.targetType}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : <EmptyNote>{t("ui.noReportsAgainstAccount", "No reports against this account or their posts.")}</EmptyNote>}
          </Section>

          <Section icon={ShieldAlert} title={t("ui.strikes", "Strikes")} count={data.strikes?.length ?? 0}>
            {data.strikes?.length ? (
              <ul className="space-y-1.5">
                {data.strikes.map((strike: any) => (
                  <li key={strike.id} className="rounded-lg bg-muted/40 px-2.5 py-2">
                    <p className="break-words text-[13px] leading-snug">{strike.reason}</p>
                    <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
                      {t("ui.severity", "Severity")} {strike.severity}/10 · {t("ui.appeal", "appeal")} {adminLabel(strike.appealStatus, "None")} · <Timestamp value={strike.createdAt} mode="datetime" />
                    </p>
                  </li>
                ))}
              </ul>
            ) : <EmptyNote>{t("ui.noStrikesOnRecord", "No strikes on record.")}</EmptyNote>}
          </Section>
        </>
      )}

      {tab === "actions" && (
        <Section
          icon={Zap}
          title={t("ui.actions", "Actions")}
          description={protectedAccount && !user.isDeleted
            ? t("ui.protectedFromModerationByRole", "This account is protected from moderation actions by your role.")
            : t("ui.actionsHint", "The same actions as the users list, without leaving this drawer.")}
        >
          {user.isDeleted ? (
            isSuper
              ? <Button variant="outline" size="sm" className={compactBtn} disabled={busy === "revive"} onClick={() => {
                  if (window.confirm(t("admin.reviveTheirProfileAndFollowerRelationships", "Revive @{{v1}}? Their profile and follower relationships return; deleted content does not. They will need to reset their password.", { v1: user.username }))) {
                    void act("revive", () => fetchAdmin(`/api/admin/users/${user.id}/revive`, { method: "POST" }), "Account revived");
                  }
                }}><RotateCcw />{t("ui.reviveAccount", "Revive account")}</Button>
              : <p className="flex items-center gap-1.5 text-[13px] text-muted-foreground"><Lock className="h-3.5 w-3.5" />{t("ui.onlySuperAdminCanRevive", "Only a super admin can revive a deleted account.")}</p>
          ) : protectedAccount ? (
            <p className="flex items-center gap-1.5 text-[13px] text-muted-foreground"><Lock className="h-3.5 w-3.5 shrink-0" />{t("ui.noActionsForProtectedAccount", "No moderation actions are available for this account with your role.")}</p>
          ) : (
            <div className="space-y-2.5">
              <label className="block space-y-1 text-[13px] font-medium">
                {t("strikes.reason", "Reason")}
                <Textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={1000} className="text-[13px]"
                  placeholder={t("ui.moderationReasonPlaceholder", "Required for warn/strike (5+ characters) and ban/restrict (10+, shown to the user)")} />
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <Button variant="outline" size="sm" className={compactBtn} disabled={busy !== null || !reasonOk(5)}
                  onClick={() => void act("warn", () => fetchAdmin(`/api/admin/users/${user.id}/warn`, { method: "POST", body: JSON.stringify({ reason: reason.trim() }) }), "Warning issued")}>
                  {t("ui.warn", "Warn")}
                </Button>
                <Button variant="outline" size="sm" className={compactBtn} disabled={busy !== null || !reasonOk(5)}
                  onClick={() => void act("strike", () => fetchAdmin(`/api/admin/users/${user.id}/strikes`, { method: "POST", body: JSON.stringify({ reason: reason.trim(), severity: 3 }) }), "Strike issued")}>
                  {t("ui.strikeSeverity3", "Strike (severity 3)")}
                </Button>
                <Button variant="outline" size="sm" className={compactBtn + " col-span-2"} disabled={busy !== null}
                  onClick={() => void act("reach", () => fetchAdmin(`/api/admin/users/${user.id}/reach`, {
                    method: "PATCH",
                    body: JSON.stringify({ reachMultiplier: Number(user.reachMultiplier ?? 1) < 1 ? 1 : 0.3 }),
                  }), Number(user.reachMultiplier ?? 1) < 1 ? "Reach restored" : "Reach limited")}>
                  {Number(user.reachMultiplier ?? 1) < 1 ? t("ui.restoreReach", "Restore reach") : t("ui.limitReach", "Limit reach")}
                </Button>
              </div>
              {isAdmin && (
                <div className="space-y-1.5 rounded-lg border border-destructive/30 bg-destructive/5 p-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-destructive">{t("ui.accountAccess", "Account access")}</p>
                  {user.isBanned ? (
                    <Button variant="outline" size="sm" className={compactBtn} disabled={busy !== null}
                      onClick={() => { if (window.confirm(t("admin.restoreTheyCanSignInAgain", "Restore @{{v1}}? They can sign in again immediately.", { v1: user.username }))) void act("unban", () => fetchAdmin(`/api/admin/users/${user.id}/ban`, { method: "POST", body: JSON.stringify({ action: "unban" }) }), "Account restored"); }}>
                      <Ban />{t("ui.restoreAccount", "Restore account")}
                    </Button>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      <span className="flex items-center gap-1.5">
                        <select aria-label={t("ui.restrictionDuration", "Restriction duration")} value={restrictDays} onChange={(event) => setRestrictDays(Number(event.target.value) as 1 | 7 | 30)}
                          className="h-8 rounded-md border border-input bg-background px-1.5 text-xs">
                          <option value={1}>{t("ui.1Day", "1 day")}</option><option value={7}>{t("ui.7Days", "7 days")}</option><option value={30}>{t("ui.30Days", "30 days")}</option>
                        </select>
                        <Button variant="outline" size="sm" className={compactBtn} disabled={busy !== null || !reasonOk(10)}
                          onClick={() => void act("restrict", () => fetchAdmin(`/api/admin/users/${user.id}/temporary-restriction`, { method: "POST", body: JSON.stringify({ durationDays: restrictDays, reason: reason.trim() }) }), "Temporary restriction applied")}>
                          {t("ui.restrict", "Restrict")}
                        </Button>
                      </span>
                      <Button variant="destructive" size="sm" className={compactBtn} disabled={busy !== null || !reasonOk(10)}
                        onClick={() => { if (window.confirm(t("admin.banIndefinitelyTheyAreSignedOut2", "Ban @{{v1}} indefinitely? They are signed out immediately and shown the reason.", { v1: user.username }))) void act("ban", () => fetchAdmin(`/api/admin/users/${user.id}/ban`, { method: "POST", body: JSON.stringify({ action: "ban", reason: reason.trim() }) }), "Account banned indefinitely"); }}>
                        <Ban />{t("ui.banIndefinitely", "Ban indefinitely")}
                      </Button>
                    </div>
                  )}
                </div>
              )}
              {!isAdmin && <p className="text-[11px] text-muted-foreground">{t("ui.moderatorActionsHint", "Moderators can warn, strike and limit reach. Bans and restrictions need an admin.")}</p>}
            </div>
          )}
        </Section>
      )}
    </div>
  );
}

function PostInspect({ data, isAdmin, busy, act, fetchAdmin, onInspectUser, onInspectGroup, onContentLinkClick, onDeleted }: {
  data: any;
  isAdmin: boolean;
  busy: string | null;
  act: ActFn;
  fetchAdmin: ReturnType<typeof useAdminFetch>;
  onInspectUser: (id: number) => void;
  onInspectGroup: (id: number) => void;
  onContentLinkClick: (event: React.MouseEvent) => void;
  onDeleted: () => void;
}) {
  const t = useT();
  const [tab, setTab] = useState<"content" | "reports" | "comments" | "actions">("content");
  const post = data?.post ?? {};
  const engagement = data.engagement ?? {};
  let attachments: { url?: string; filename?: string; mimeType?: string }[] = [];
  try {
    const parsed = typeof post.attachments === "string" ? JSON.parse(post.attachments) : post.attachments;
    if (Array.isArray(parsed)) attachments = parsed;
  } catch { attachments = []; }
  let tags: string[] = [];
  try {
    const parsed = typeof post.tags === "string" ? JSON.parse(post.tags) : post.tags;
    if (Array.isArray(parsed)) tags = parsed.filter(Boolean).map(String);
  } catch { tags = typeof post.tags === "string" && post.tags ? [post.tags] : []; }

  const moderate = (key: string, changes: { hidden?: boolean; distributionLimited?: boolean }, title: string) =>
    act(key, () => fetchAdmin(`/api/admin/posts/${post.id}/moderation`, { method: "PATCH", body: JSON.stringify(changes) }), title);

  return (
    <div className="space-y-2.5">
      {/* Identity card */}
      <div className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-sm">
        <div className="h-2 bg-gradient-to-r from-violet-600/80 via-primary/70 to-amber-500/70" />
        <div className="px-3 py-2.5">
          <p className="break-words text-base font-semibold leading-tight">{post?.title || `${adminLabel(post.type)} #${post.id}`}</p>
          <div className="mt-1.5 flex flex-wrap gap-1">
            <Pill variant={post.isDeleted || post.moderationHiddenAt ? "destructive" : "secondary"}>{postStatusLabel(post)}</Pill>
            <Pill variant="outline">{adminLabel(post.type)}</Pill>
            <Pill variant="outline">{adminLabel(post.visibility)}</Pill>
            {post.distributionLimited && <Pill variant="outline">{t("ui.distributionLimited", "Distribution limited")}</Pill>}
            {post.contentWarning && <Pill variant="outline">{adminLabel(post.contentWarning)}</Pill>}
            <Pill variant="outline">#{post.id}</Pill>
          </div>
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            {t("ui.posted", "Posted")} <Timestamp value={post.createdAt} mode="datetime" />
            {post.editedCount ? ` · ${t("ui.editedTimes", "edited")} ${post.editedCount}×` : ""}
            {post.scheduledAt ? <> · {t("ui.scheduled", "scheduled")} <Timestamp value={post.scheduledAt} mode="datetime" /></> : ""}
          </p>

          {post.authorId && (
            <div className="mt-2.5 flex items-center gap-2 rounded-lg bg-muted/40 px-2.5 py-2">
              <Avatar url={post.authorAvatarUrl} name={post.authorDisplayName || post.authorUsername} size="h-9 w-9 text-sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium leading-tight">
                  {post.authorDisplayName || `@${post.authorUsername}`}
                  {post.authorUsername && post.authorDisplayName ? <span className="font-normal text-muted-foreground"> (@{post.authorUsername})</span> : ""}
                </p>
                <p className="truncate text-[11px] leading-tight text-muted-foreground">
                  {adminLabel(post.authorRole)} · {post.authorIsBanned ? t("ui.currentlyBannedRestricted", "currently banned/restricted") : t("ui.accountActive", "account active")}
                  {data.authorTrust ? ` · ${t("ui.trust", "trust")} ${Math.round(Number(data.authorTrust.uti) || 0)}/100 (${adminLabel(data.authorTrust.creatorLevel, "New Voice")})` : ""}
                  {post.authorIsOfficialAccount ? ` · ${t("ui.officialAccount", "official account")}` : ""}
                  {post.authorIsAi ? ` · ${t("trust.aiAccount", "AI account")}` : ""}
                </p>
              </div>
              <Button variant="outline" size="sm" className={compactBtn + " h-7 shrink-0"} onClick={() => onInspectUser(post.authorId)}>
                {t("ui.inspectAuthor", "Inspect author")}
              </Button>
            </div>
          )}
          {post.groupId && (
            <Button variant="outline" size="sm" className={compactBtn + " mt-2 h-7"} onClick={() => onInspectGroup(post.groupId)}>
              <Users />{t("ui.inspectGroup", "Inspect group")}{post.groupName ? `: ${post.groupName}` : ` #${post.groupId}`}
            </Button>
          )}
        </div>
      </div>

      <KpiStrip items={[
        { label: t("ui.likes", "Likes"), value: Number(engagement.likes ?? 0) },
        { label: t("ui.comments", "Comments"), value: Number(engagement.comments ?? 0) },
        { label: t("ui.shares", "Shares"), value: Number(engagement.shares ?? 0) },
        { label: t("ui.reposts", "Reposts"), value: Number(engagement.reposts ?? 0) },
      ]} />

      <TabBar
        label={t("ui.inspectPostSections", "Post inspection sections")}
        active={tab}
        onChange={setTab}
        tabs={[
          { key: "content", label: t("ui.content", "Content") },
          { key: "reports", label: t("ui.reports", "Reports"), count: data.reports?.length ?? 0 },
          { key: "comments", label: t("ui.comments", "Comments"), count: Number(engagement.comments ?? 0) },
          { key: "actions", label: t("ui.actions", "Actions") },
        ]}
      />

      {tab === "content" && (
        <>
          <Section icon={FileText} title={t("ui.fullContentEvidence", "Full content (evidence)")} description={t("ui.fullContentEvidenceHint", "Exact text and media as stored, not a summary.")}>
            <div className="space-y-2">
              {post.imageUrl && <img src={mediaUrl(post.imageUrl)} alt={t("ui.postMedia", "Post media")} className="max-h-72 w-full rounded-lg bg-muted object-contain" />}
              {post.excerpt && <p className="text-[13px] font-medium leading-snug text-muted-foreground">{post.excerpt}</p>}
              {/* In-app links in the evidence open in this drawer instead of
                  navigating out of Admin (see handleContentLinkClick). */}
              <div onClick={onContentLinkClick} className="prose prose-sm max-w-none break-words dark:prose-invert" dangerouslySetInnerHTML={{ __html: safeHtml(post.content || "") }} />
              {tags.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {tags.map((tag) => <Pill key={tag} variant="outline">#{tag}</Pill>)}
                </div>
              )}
              {post.externalUrl && <p className="break-all text-[11px] text-muted-foreground">{t("ui.externalUrlOnThisPost", "External URL on this post:")} {post.externalUrl}</p>}
              {attachments.length > 0 && (
                <ul className="space-y-1 text-[13px] text-muted-foreground">
                  {attachments.map((attachment, index) => (
                    <li key={index} className="break-all rounded-md border border-border/70 px-2.5 py-1.5">
                      {attachment.filename || attachment.mimeType || `${t("ui.attachment", "Attachment")} ${index + 1}`}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Section>

          <Section icon={Activity} title={t("ui.engagement", "Engagement")} description={t("ui.engagementHint", "Totals and record details for this post.")}>
            <FactGrid>
              <Fact label={t("ui.likes", "Likes")}>{Number(engagement.likes ?? 0).toLocaleString()}</Fact>
              <Fact label={t("ui.comments", "Comments")}>{Number(engagement.comments ?? 0).toLocaleString()}</Fact>
              <Fact label={t("ui.shares", "Shares")}>{Number(engagement.shares ?? 0).toLocaleString()}</Fact>
              <Fact label={t("ui.reposts", "Reposts")}>{Number(engagement.reposts ?? 0).toLocaleString()}</Fact>
              {typeof post.shareClickCount === "number" && <Fact label={t("ui.shareClicks", "Share clicks")}>{post.shareClickCount.toLocaleString()}</Fact>}
              <Fact label={t("ui.editedTimes", "Edited")}>{Number(post.editedCount ?? 0).toLocaleString()}×</Fact>
              {post.authorCreatedAt && <Fact label={t("ui.authorJoined", "Author joined")}><Timestamp value={post.authorCreatedAt} mode="date" /></Fact>}
              {post.updatedAt && <Fact label={t("ui.lastUpdated", "Last updated")}><Timestamp value={post.updatedAt} mode="datetime" /></Fact>}
            </FactGrid>
          </Section>
        </>
      )}

      {tab === "reports" && (
        <Section icon={Flag} title={t("ui.reportsOnThisPost", "Reports on this post")} count={data.reports?.length ?? 0}>
          {data.reports?.length ? (
            <ul className="space-y-1.5">
              {data.reports.map((report: any) => (
                <li key={report.id} className="rounded-lg bg-muted/40 px-2.5 py-2">
                  <p className="break-words text-[13px] leading-snug">{report.reason}</p>
                  <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
                    {adminLabel(report.category)} · {adminLabel(report.priority)} {t("ui.priority", "priority")} · {adminLabel(report.status)} · <Timestamp value={report.createdAt} mode="datetime" />
                  </p>
                </li>
              ))}
            </ul>
          ) : <EmptyNote>{t("ui.noReportsOnThisPost", "No reports on this post.")}</EmptyNote>}
        </Section>
      )}

      {tab === "comments" && (
        <Section
          icon={MessageSquare}
          title={t("ui.comments", "Comments")}
          count={Number(engagement.comments ?? 0)}
          description={data.commentsVisible
            ? t("ui.commentsHint", "Latest 50, newest first.")
            : t("ui.commentsNeedPermission", "Comment bodies need the content-management permission (admins). Counts above still apply.")}
        >
          {data.commentsVisible && (data.comments?.length ? (
            <ul className="space-y-1.5">
              {data.comments.map((comment: any) => (
                <li key={comment.id} className="rounded-lg border border-border/70 px-2.5 py-2">
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => comment.authorId && onInspectUser(comment.authorId)} className="min-w-0 truncate text-xs font-medium text-primary hover:underline">
                      {comment.authorDisplayName || `@${comment.authorUsername}`}
                    </button>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      <Timestamp value={comment.createdAt} mode="datetime" />{comment.parentCommentId ? ` · ${t("ui.reply", "reply")}` : ""}
                    </span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-snug">{comment.content}</p>
                </li>
              ))}
            </ul>
          ) : <EmptyNote>{t("ui.noCommentsOnThisPost", "No comments on this post.")}</EmptyNote>)}
        </Section>
      )}

      {tab === "actions" && (
        <Section
          icon={Zap}
          title={t("ui.actions", "Actions")}
          description={isAdmin
            ? t("ui.postActionsHint", "Moderation controls for this post, without leaving Admin.")
            : t("ui.moderatorPostActionsHint", "Moderators can inspect this post; takedown and deletion need an admin.")}
        >
          {isAdmin && !post.isDeleted && (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-1.5">
                {(post.isPublished || post.moderationHiddenAt) && (
                  <Button variant="outline" size="sm" className={compactBtn} disabled={busy !== null}
                    onClick={() => void moderate("hidden", { hidden: !post.moderationHiddenAt }, post.moderationHiddenAt ? "Post restored" : "Post taken down")}>
                    {post.moderationHiddenAt ? <Eye /> : <EyeOff />}
                    {post.moderationHiddenAt ? t("ui.restoreVisibility", "Restore visibility") : t("ui.takeDown", "Take down")}
                  </Button>
                )}
                <Button variant="outline" size="sm" className={compactBtn} disabled={busy !== null}
                  onClick={() => void moderate("distribution", { distributionLimited: !post.distributionLimited }, post.distributionLimited ? "Distribution restored" : "Distribution limited")}>
                  <Zap />{post.distributionLimited ? t("ui.restoreDistribution", "Restore distribution") : t("ui.limitDistribution", "Limit distribution")}
                </Button>
                {post.isPublished && !post.moderationHiddenAt && (
                  <Button variant="outline" size="sm" className={compactBtn} disabled={busy !== null}
                    onClick={() => void act("unpublish", () => fetchAdmin(`/api/admin/posts/${post.id}/unpublish`, { method: "PATCH", body: JSON.stringify({}) }), "Post unpublished")}>
                    {t("ui.unpublish", "Unpublish")}
                  </Button>
                )}
              </div>
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-2">
                <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-destructive">{t("ui.permanent", "Permanent")}</p>
                <Button variant="destructive" size="sm" className={compactBtn} disabled={busy !== null}
                  onClick={() => {
                    if (window.confirm("Permanently delete this post? The post, its comments and reactions are removed. This cannot be undone.")) {
                      void act("delete", async () => {
                        await fetchAdmin(`/api/admin/posts/${post.id}`, { method: "DELETE" });
                        onDeleted();
                      }, "Post permanently deleted");
                    }
                  }}>
                  <Trash2 />{t("ui.deletePermanently", "Delete permanently")}
                </Button>
              </div>
            </div>
          )}
          {isAdmin && post.isDeleted && (
            <p className="flex items-center gap-1.5 text-[13px] text-muted-foreground"><ShieldAlert className="h-4 w-4 shrink-0" />{t("ui.postDeletedNoActions", "This post is deleted; no further actions apply.")}</p>
          )}
          {!isAdmin && (
            <p className="flex items-center gap-1.5 text-[13px] text-muted-foreground"><Lock className="h-3.5 w-3.5 shrink-0" />{t("ui.noPostActionsForRole", "No moderation actions are available for this post with your role.")}</p>
          )}
        </Section>
      )}
    </div>
  );
}
