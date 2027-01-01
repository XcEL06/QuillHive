import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Ban, Eye, EyeOff, RotateCcw, ShieldAlert, Trash2, Zap } from "lucide-react";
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
 * private messages, …). Private-message targets are deliberately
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

interface Props extends AdminProps {
  target: InspectTarget | null;
  onClose: () => void;
  /** Called after an action inside the drawer so the list behind refreshes. */
  onChanged?: () => void;
}

/**
 * Inline inspection drawer: profile, posts, activity, trust, account
 * status and the existing moderation actions for any user, plus full
 * post/content detail — without leaving Admin. Private messages are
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
          if (fresh) { setData({ record: fresh }); return; }
          if (!item.snapshot) throw new Error("This record is no longer in the latest admin list.");
        } catch (err) {
          if (!item.snapshot) throw err;
        }
        setData({ record: item.snapshot });
        return;
      }
      setData(await fetchAdmin(`/api/admin/${item.kind === "user" ? "users" : "posts"}/${item.id}/inspect`));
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
          else toast({ title: "Could not open that profile in Admin", description: `@${username} was not found in the admin user list.`, variant: "destructive" });
        })
        .catch((err) => toast({ title: "Could not open that profile in Admin", description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }));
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
          else toast({ title: "Could not open that group in Admin", description: "It is not in the latest admin group list.", variant: "destructive" });
        })
        .catch((err) => toast({ title: "Could not open that group in Admin", description: err instanceof Error ? err.message : "Request failed", variant: "destructive" }));
      return;
    }
    toast({ title: "That link stays closed in Admin", description: "In-app links in post evidence open inside this drawer; this one has no admin inspection view." });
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
        <SheetHeader className="border-b border-border/70 px-4 py-3 pe-12 text-start">
          <div className="flex items-center gap-2">
            {stack.length > 1 && (
              <Button variant="ghost" size="sm" className="h-8 px-2" onClick={back} aria-label={t("ui.backToPreviousInspection", "Back to previous inspection")}>
                <ArrowLeft className="h-4 w-4" />
              </Button>
            )}
            <div className="min-w-0">
              <SheetTitle className="truncate text-base">
                {current?.kind === "post" ? t("ui.inspectPost", "Inspect post")
                  : current?.kind === "group" ? "Inspect group"
                  : current?.kind === "opportunity" ? "Inspect opportunity"
                  : t("ui.inspectUser", "Inspect user")}
              </SheetTitle>
              <SheetDescription className="text-xs">
                {current?.kind === "group" || current?.kind === "opportunity"
                  ? "Inside Admin only — you stay in the console. Private messages are never shown."
                  : t("ui.insideAdminOnlyThisViewIs", "Inside Admin only — this view is audit-logged. Private messages are never shown.")}
              </SheetDescription>
            </div>
          </div>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {loading && <div className="space-y-3" aria-label={t("ui.loadingInspection", "Loading inspection")}>{[1, 2, 3].map((row) => <div key={row} className="h-16 animate-pulse rounded-lg bg-muted" />)}</div>}
          {!loading && error && (
            <div className="rounded-lg border border-destructive/40 p-4 text-sm">
              <p className="font-medium">{t("ui.couldNotLoadThis", "Could not load this")} {current?.kind ?? t("ui.record", "record")}</p>
              <p className="mt-1 break-words text-xs text-muted-foreground">{error}</p>
              {current && <Button variant="outline" size="sm" className="mt-3 h-8" onClick={() => void load(current)}>{t("common.tryAgain", "Try again")}</Button>}
            </div>
          )}
          {!loading && !error && data && current?.kind === "user" && (
            <UserInspect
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
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {description && <p className="text-xs text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-sm">{children}</dd>
    </div>
  );
}

function CountGrid({ items }: { items: [string, number][] }) {
  return (
    <dl className="grid grid-cols-3 gap-2 sm:grid-cols-4">
      {items.map(([label, value]) => (
        <div key={label} className="rounded-lg border border-border/70 bg-muted/20 px-2.5 py-2">
          <dd className="text-base font-semibold tabular-nums">{Number(value ?? 0).toLocaleString()}</dd>
          <dt className="text-[10px] leading-tight text-muted-foreground">{label}</dt>
        </div>
      ))}
    </dl>
  );
}

type ActFn = (key: string, run: () => Promise<unknown>, successTitle: string) => Promise<void>;

function GroupInspect({ record: group, onInspectUser }: { record: any; onInspectUser: (id: number) => void }) {
  const rules = Array.isArray(group.rules) ? group.rules.filter(Boolean) : [];
  return (
    <div className="space-y-5">
      <div>
        <p className="break-words text-base font-semibold leading-tight">{group.name || `Group #${group.id}`}</p>
        <p className="mt-0.5 break-all text-xs text-muted-foreground">{group.slug ? `/${group.slug}` : ""} · group #{group.id}</p>
        <div className="mt-1.5 flex flex-wrap gap-1">
          <Badge variant={group.isDeleted || group.isArchived ? "destructive" : "secondary"} className="text-[10px]">
            {group.isDeleted ? "Deleted" : group.isArchived ? "Archived" : "Active"}
          </Badge>
          <Badge variant="outline" className="text-[10px]">{adminLabel(group.type)}</Badge>
          {group.privacy && <Badge variant="outline" className="text-[10px]">{adminLabel(group.privacy)}</Badge>}
          {group.isVerified && <Badge variant="secondary" className="text-[10px]">Verified</Badge>}
          {group.isPromoted && <Badge variant="secondary" className="text-[10px]">Promoted</Badge>}
        </div>
        {group.creatorId && (
          <button type="button" onClick={() => onInspectUser(group.creatorId)} className="mt-2 text-sm font-medium text-primary hover:underline">
            Inspect creator (account #{group.creatorId})
          </button>
        )}
      </div>
      {group.description && (
        <Section title="Description">
          <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{group.description}</p>
        </Section>
      )}
      <Section title="Group details" description="As loaded from the admin group list. Verify/promote controls stay on the Groups list behind this drawer.">
        <dl className="grid grid-cols-2 gap-x-3 gap-y-3">
          {group.category && <Fact label="Category">{adminLabel(group.category)}</Fact>}
          {typeof group.memberCount === "number" && <Fact label="Members">{group.memberCount.toLocaleString()}</Fact>}
          {group.createdAt && <Fact label="Created"><Timestamp value={group.createdAt} mode="datetime" /></Fact>}
          {group.promotedUntil && <Fact label="Promoted until"><Timestamp value={group.promotedUntil} mode="datetime" /></Fact>}
          <Fact label="Posting">{group.isAnnouncementOnly ? "Announcements only" : "Members can post"}</Fact>
          <Fact label="Join approval">{group.requireApprovalAll ? "All joins need approval" : group.requireApprovalFirstThree ? "First three joins need approval" : "No approval needed"}</Fact>
          {Array.isArray(group.tags) && group.tags.length > 0 && <Fact label="Tags">{group.tags.join(", ")}</Fact>}
        </dl>
      </Section>
      {rules.length > 0 && (
        <Section title={`Rules (${rules.length})`}>
          <ul className="list-disc space-y-1 ps-5 text-sm text-muted-foreground">
            {rules.map((rule: string, index: number) => <li key={index} className="break-words">{rule}</li>)}
          </ul>
        </Section>
      )}
    </div>
  );
}

function OpportunityInspect({ record: opportunity, onInspectUser }: { record: any; onInspectUser: (id: number) => void }) {
  const skills = (() => {
    try {
      const parsed = typeof opportunity.skills === "string" ? JSON.parse(opportunity.skills) : opportunity.skills;
      return Array.isArray(parsed) ? parsed.filter(Boolean) : [];
    } catch { return []; }
  })();
  const budget = opportunity.budgetMin != null || opportunity.budgetMax != null
    ? `${opportunity.budgetCurrency ? `${opportunity.budgetCurrency} ` : ""}${opportunity.budgetMin ?? "—"}–${opportunity.budgetMax ?? "—"}${opportunity.budgetPeriod ? ` / ${opportunity.budgetPeriod}` : ""}`
    : opportunity.budget != null ? String(opportunity.budget) : null;
  return (
    <div className="space-y-5">
      <div>
        <p className="break-words text-base font-semibold leading-tight">{opportunity.title || `Opportunity #${opportunity.id}`}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">Opportunity #{opportunity.id}</p>
        <div className="mt-1.5 flex flex-wrap gap-1">
          <Badge variant={opportunity.isApproved && opportunity.isActive ? "secondary" : "destructive"} className="text-[10px]">
            {adminLabel(opportunity.moderationStatus || (opportunity.isApproved ? "approved" : "pending"))}
          </Badge>
          <Badge variant="outline" className="text-[10px]">{adminLabel(opportunity.type)}</Badge>
          {!opportunity.isActive && <Badge variant="outline" className="text-[10px]">Closed</Badge>}
          {opportunity.isFeatured && <Badge variant="secondary" className="text-[10px]">Featured</Badge>}
        </div>
        {opportunity.authorId && (
          <button type="button" onClick={() => onInspectUser(opportunity.authorId)} className="mt-2 text-sm font-medium text-primary hover:underline">
            Inspect creator (account #{opportunity.authorId})
          </button>
        )}
      </div>
      <Section title="Full description (evidence)" description="Exact listing text as stored. Approve/reject/feature controls stay on the Opportunities list behind this drawer.">
        <p className="whitespace-pre-wrap break-words text-sm">{opportunity.description || "No description."}</p>
      </Section>
      <Section title="Listing details">
        <dl className="grid grid-cols-2 gap-x-3 gap-y-3">
          {opportunity.companyName && <Fact label="Company">{opportunity.companyName}</Fact>}
          {opportunity.category && <Fact label="Category">{adminLabel(opportunity.category)}</Fact>}
          <Fact label="Location">{opportunity.remote ? "Remote" : opportunity.location || "On site"}</Fact>
          {opportunity.compensation && <Fact label="Compensation">{opportunity.compensation}</Fact>}
          {budget && <Fact label="Budget">{budget}</Fact>}
          {opportunity.feeDetails && <Fact label="Fee details">{opportunity.feeDetails}</Fact>}
          {skills.length > 0 && <Fact label="Skills">{skills.join(", ")}</Fact>}
          {opportunity.createdAt && <Fact label="Posted"><Timestamp value={opportunity.createdAt} mode="datetime" /></Fact>}
          {opportunity.expiresAt && <Fact label="Expires"><Timestamp value={opportunity.expiresAt} mode="datetime" /></Fact>}
          {opportunity.featuredUntil && <Fact label="Featured until"><Timestamp value={opportunity.featuredUntil} mode="datetime" /></Fact>}
          {typeof opportunity.viewCount === "number" && <Fact label="Views">{opportunity.viewCount.toLocaleString()}</Fact>}
          {typeof opportunity.clickCount === "number" && <Fact label="Clicks">{opportunity.clickCount.toLocaleString()}</Fact>}
          {/* Apply destinations are evidence text here, not links out of Admin. */}
          {opportunity.applyUrl && <Fact label="Apply URL">{opportunity.applyUrl}</Fact>}
          {opportunity.applyEmail && <Fact label="Apply email">{opportunity.applyEmail}</Fact>}
        </dl>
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
  const user = data.user;
  const trust = data.trustScore ?? {};
  const activity = data.activity ?? {};
  const protectedAccount = user.id === currentUser.id || user.role === "super_admin"
    || (user.role === "admin" && !isSuper) || user.isOfficialAccount;
  const reasonOk = (min: number) => reason.trim().length >= min;

  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3">
        {user.avatarUrl
          ? <img src={mediaUrl(user.avatarUrl)} alt="" className="h-12 w-12 shrink-0 rounded-full object-cover" />
          : <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary/10 text-base font-semibold text-primary">{(user.displayName || user.username || "?")[0]}</span>}
        <div className="min-w-0 flex-1">
          <p className="break-words text-base font-semibold leading-tight">{user.displayName || t("ui.unnamedUser", "Unnamed user")}</p>
          <p className="break-all text-xs text-muted-foreground">@{user.username} · {user.email}</p>
          <div className="mt-1.5 flex flex-wrap gap-1">
            <Badge variant={user.isBanned ? "destructive" : "secondary"} className="text-[10px]">{accountStatusLabel(user)}</Badge>
            <Badge variant="outline" className="text-[10px]">{adminLabel(user.role)}</Badge>
            {user.isOfficialAccount && <Badge variant="secondary" className="text-[10px]">{t("ui.officialAccount", "Official account")}</Badge>}
            {user.isAi && <Badge variant="outline" className="text-[10px]">{t("trust.aiAccount", "AI account")}</Badge>}
            {user.isPremium && <Badge variant="outline" className="text-[10px]">{t("nav.premium", "Premium")}</Badge>}
            {user.isFeatured && <Badge variant="outline" className="text-[10px]">{t("levels.featured", "Featured")}</Badge>}
          </div>
        </div>
      </div>

      {(user.headline || user.bio) && (
        <Section title={t("nav.profile", "Profile")}>
          {user.headline && <p className="text-sm font-medium">{user.headline}</p>}
          {user.bio && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{user.bio}</p>}
        </Section>
      )}

      <Section title={t("settings.account", "Account")} description={t("ui.statusContactAndProfileSettingsOn", "Status, contact and profile settings on record.")}>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-3">
          <Fact label={t("groups.joined", "Joined")}><Timestamp value={user.createdAt} mode="datetime" /></Fact>
          <Fact label={t("ui.emailVerified", "Email verified")}>{user.emailVerified ? t("ui.yes", "Yes") : t("ui.no", "No")}</Fact>
          <Fact label={t("ui.profileVisibility", "Profile visibility")}>{adminLabel(user.profileVisibility)}</Fact>
          <Fact label={t("auth.language", "Language")}>{adminLabel(user.lang)}</Fact>
          {(user.location || user.country) && <Fact label={t("cv.location", "Location")}>{[user.location, user.country].filter(Boolean).join(", ")}</Fact>}
          {user.website && <Fact label={t("settings.website", "Website")}>{user.website}</Fact>}
          {user.isBanned && <Fact label={t("ui.restrictionEnds", "Restriction ends")}>{user.bannedUntil ? <Timestamp value={user.bannedUntil} mode="datetime" /> : t("ui.noExpiryPermanent", "No expiry (permanent)")}</Fact>}
          {user.isDeleted && user.deletedAt && <Fact label={t("ui.deleted", "Deleted")}><Timestamp value={user.deletedAt} mode="datetime" /></Fact>}
        </dl>
        {user.isBanned && user.banReason && (
          <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
            <span className="font-medium">{t("ui.banReason", "Ban reason:")} </span>{user.banReason}
          </p>
        )}
      </Section>

      <Section title={t("ui.trust", "Trust")} description={t("ui.scoreAndReachControlsForThis", "Score and reach controls for this account.")}>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-3">
          <Fact label={t("ui.trustScore", "Trust score")}>{Math.round(Number(trust.uti) || 0)} / 100</Fact>
          <Fact label={t("ui.level", "Level")}>{adminLabel(trust.creatorLevel, "New Voice")}</Fact>
          <Fact label={t("trust.tier", "Tier")}>{adminLabel(trust.tier)}</Fact>
          <Fact label={t("ui.reachMultiplier", "Reach multiplier")}>{Number(user.reachMultiplier ?? 1).toFixed(2)}×</Fact>
        </dl>
      </Section>

      <Section title="Activity summary" description="Counts across the platform. Private messages are not counted or shown.">
        <CountGrid items={[
          ["Published posts", activity.publishedPosts],
          ["Drafts", activity.draftPosts],
          ["Comments", activity.commentsMade],
          ["Followers", activity.followers],
          ["Following", activity.following],
          ["Groups joined", activity.groupsJoined],
          ["Likes received", activity.likesReceived],
          ["Likes given", activity.likesGiven],
          ["Reports filed", activity.reportsFiled],
          ["Reports against", activity.reportsAgainst],
          ["Strikes", activity.strikes],
          ["Deleted posts", activity.deletedPosts],
        ]} />
        <p className="text-xs text-muted-foreground">
          {activity.lastPostAt ? <>Last post <Timestamp value={activity.lastPostAt} mode="datetime" /></> : "No posts yet"}
          {activity.lastCommentAt ? <> · last comment <Timestamp value={activity.lastCommentAt} mode="datetime" /></> : ""}
        </p>
      </Section>

      <Section title={`Recent posts (${data.posts?.length ?? 0})`} description="Latest 20, newest first. Open one to inspect it here.">
        {data.posts?.length ? (
          <ul className="divide-y divide-border/60 rounded-lg border border-border/70">
            {data.posts.map((post: any) => (
              <li key={post.id}>
                <button type="button" onClick={() => onInspectPost(post.id)} className="flex w-full items-center gap-2 px-3 py-2.5 text-start hover:bg-muted/40">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{post.title || post.excerpt || `${adminLabel(post.type)} #${post.id}`}</span>
                    <span className="block text-xs text-muted-foreground">{adminLabel(post.type)} · <Timestamp value={post.createdAt} mode="datetime" /></span>
                  </span>
                  <Badge variant="outline" className="shrink-0 text-[10px]">{postStatusLabel(post)}</Badge>
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No posts.</p>}
      </Section>

      <Section title={`Reports against this account (${data.reportsAgainst?.length ?? 0})`}>
        {data.reportsAgainst?.length ? (
          <ul className="space-y-2">
            {data.reportsAgainst.map((report: any) => (
              <li key={report.id} className="rounded-lg bg-muted/30 p-3">
                <p className="break-words text-sm">{report.reason}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {adminLabel(report.targetType)} · {adminLabel(report.category)} · {adminLabel(report.priority)} priority · {adminLabel(report.status)} · <Timestamp value={report.createdAt} mode="datetime" />
                </p>
                {(report.targetType === "post" || (report.targetType === "group" && isAdmin)) && (
                  <button type="button" className="mt-1 text-xs font-medium text-primary hover:underline" onClick={() => onInspectTarget({ kind: report.targetType, id: report.targetId })}>
                    Inspect reported {report.targetType}
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No reports against this account or their posts.</p>}
      </Section>

      <Section title={`Strikes (${data.strikes?.length ?? 0})`}>
        {data.strikes?.length ? (
          <ul className="space-y-2">
            {data.strikes.map((strike: any) => (
              <li key={strike.id} className="rounded-lg bg-muted/30 p-3">
                <p className="break-words text-sm">{strike.reason}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t("ui.severity", "Severity")} {strike.severity}/10 · appeal {adminLabel(strike.appealStatus, "None")} · <Timestamp value={strike.createdAt} mode="datetime" />
                </p>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No strikes on record.</p>}
      </Section>

      <Section title={t("ui.actions", "Actions")} description={protectedAccount ? "This account is protected from moderation actions by your role." : "The same actions as the users list, without leaving this drawer."}>
        {user.isDeleted ? (
          isSuper
            ? <Button variant="outline" size="sm" className="h-8" disabled={busy === "revive"} onClick={() => {
                if (window.confirm(`Revive @${user.username}? Their profile and follower relationships return; deleted content does not. They will need to reset their password.`)) {
                  void act("revive", () => fetchAdmin(`/api/admin/users/${user.id}/revive`, { method: "POST" }), "Account revived");
                }
              }}><RotateCcw className="me-1.5 h-3.5 w-3.5" />Revive account</Button>
            : <p className="text-sm text-muted-foreground">Only a super admin can revive a deleted account.</p>
        ) : !protectedAccount && (
          <div className="space-y-3">
            <label className="block space-y-1.5 text-sm font-medium">
              {t("strikes.reason", "Reason")}
              <Textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={1000}
                placeholder="Required for warn/strike (5+ characters) and ban/restrict (10+, shown to the user)" />
            </label>
            <div className="flex flex-wrap gap-1.5">
              <Button variant="outline" size="sm" className="h-8" disabled={busy !== null || !reasonOk(5)}
                onClick={() => void act("warn", () => fetchAdmin(`/api/admin/users/${user.id}/warn`, { method: "POST", body: JSON.stringify({ reason: reason.trim() }) }), "Warning issued")}>
                {t("ui.warn", "Warn")}
              </Button>
              <Button variant="outline" size="sm" className="h-8" disabled={busy !== null || !reasonOk(5)}
                onClick={() => void act("strike", () => fetchAdmin(`/api/admin/users/${user.id}/strikes`, { method: "POST", body: JSON.stringify({ reason: reason.trim(), severity: 3 }) }), "Strike issued")}>
                Strike (severity 3)
              </Button>
              <Button variant="outline" size="sm" className="h-8" disabled={busy !== null}
                onClick={() => void act("reach", () => fetchAdmin(`/api/admin/users/${user.id}/reach`, {
                  method: "PATCH",
                  body: JSON.stringify({ reachMultiplier: Number(user.reachMultiplier ?? 1) < 1 ? 1 : 0.3 }),
                }), Number(user.reachMultiplier ?? 1) < 1 ? "Reach restored" : "Reach limited")}>
                {Number(user.reachMultiplier ?? 1) < 1 ? "Restore reach" : "Limit reach"}
              </Button>
              {isAdmin && (user.isBanned ? (
                <Button variant="outline" size="sm" className="h-8" disabled={busy !== null}
                  onClick={() => { if (window.confirm(`Restore @${user.username}? They can sign in again immediately.`)) void act("unban", () => fetchAdmin(`/api/admin/users/${user.id}/ban`, { method: "POST", body: JSON.stringify({ action: "unban" }) }), "Account restored"); }}>
                  <Ban className="me-1.5 h-3.5 w-3.5" />Restore account
                </Button>
              ) : (
                <>
                  <span className="flex items-center gap-1.5">
                    <select aria-label="Restriction duration" value={restrictDays} onChange={(event) => setRestrictDays(Number(event.target.value) as 1 | 7 | 30)}
                      className="h-8 rounded-md border border-input bg-background px-2 text-sm">
                      <option value={1}>{t("ui.1Day", "1 day")}</option><option value={7}>{t("ui.7Days", "7 days")}</option><option value={30}>{t("ui.30Days", "30 days")}</option>
                    </select>
                    <Button variant="outline" size="sm" className="h-8" disabled={busy !== null || !reasonOk(10)}
                      onClick={() => void act("restrict", () => fetchAdmin(`/api/admin/users/${user.id}/temporary-restriction`, { method: "POST", body: JSON.stringify({ durationDays: restrictDays, reason: reason.trim() }) }), "Temporary restriction applied")}>
                      Restrict
                    </Button>
                  </span>
                  <Button variant="destructive" size="sm" className="h-8" disabled={busy !== null || !reasonOk(10)}
                    onClick={() => { if (window.confirm(`Ban @${user.username} indefinitely? They are signed out immediately and shown the reason.`)) void act("ban", () => fetchAdmin(`/api/admin/users/${user.id}/ban`, { method: "POST", body: JSON.stringify({ action: "ban", reason: reason.trim() }) }), "Account banned indefinitely"); }}>
                    <Ban className="me-1.5 h-3.5 w-3.5" />Ban indefinitely
                  </Button>
                </>
              ))}
            </div>
            {!isAdmin && <p className="text-xs text-muted-foreground">Moderators can warn, strike and limit reach. Bans and restrictions need an admin.</p>}
          </div>
        )}
      </Section>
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
  const post = data.post;
  const engagement = data.engagement ?? {};
  let attachments: { url?: string; filename?: string; mimeType?: string }[] = [];
  try {
    const parsed = typeof post.attachments === "string" ? JSON.parse(post.attachments) : post.attachments;
    if (Array.isArray(parsed)) attachments = parsed;
  } catch { attachments = []; }

  const moderate = (key: string, changes: { hidden?: boolean; distributionLimited?: boolean }, title: string) =>
    act(key, () => fetchAdmin(`/api/admin/posts/${post.id}/moderation`, { method: "PATCH", body: JSON.stringify(changes) }), title);

  return (
    <div className="space-y-5">
      <div>
        <p className="break-words text-base font-semibold leading-tight">{post.title || `${adminLabel(post.type)} #${post.id}`}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          <Badge variant={post.isDeleted || post.moderationHiddenAt ? "destructive" : "secondary"} className="text-[10px]">{postStatusLabel(post)}</Badge>
          <Badge variant="outline" className="text-[10px]">{adminLabel(post.type)}</Badge>
          <Badge variant="outline" className="text-[10px]">{adminLabel(post.visibility)}</Badge>
          {post.contentWarning && <Badge variant="outline" className="text-[10px]">{adminLabel(post.contentWarning)}</Badge>}
        </div>
        {post.authorId && (
          <button type="button" onClick={() => onInspectUser(post.authorId)} className="mt-2 text-sm font-medium text-primary hover:underline">
            Inspect author: {post.authorDisplayName || `@${post.authorUsername}`}{post.authorUsername ? ` (@${post.authorUsername})` : ""}
          </button>
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          {t("ui.posted", "Posted")} <Timestamp value={post.createdAt} mode="datetime" />
          {post.editedCount ? ` · edited ${post.editedCount}×` : ""}
          {post.scheduledAt ? <> · scheduled <Timestamp value={post.scheduledAt} mode="datetime" /></> : ""}
        </p>
        {post.groupId && (
          <button type="button" onClick={() => onInspectGroup(post.groupId)} className="mt-1 text-sm font-medium text-primary hover:underline">
            Inspect group{post.groupName ? `: ${post.groupName}` : ` #${post.groupId}`}
          </button>
        )}
        {post.authorId && (
          <p className="mt-1 text-xs text-muted-foreground">
            Author: {adminLabel(post.authorRole)} · {post.authorIsBanned ? "currently banned/restricted" : "account active"}
            {data.authorTrust ? ` · trust ${Math.round(Number(data.authorTrust.uti) || 0)}/100 (${adminLabel(data.authorTrust.creatorLevel, "New Voice")})` : ""}
            {post.authorCreatedAt ? <> · joined <Timestamp value={post.authorCreatedAt} mode="date" /></> : ""}
            {post.authorIsOfficialAccount ? " · official account" : ""}{post.authorIsAi ? " · AI account" : ""}
          </p>
        )}
      </div>

      <Section title="Engagement" description="Totals for this post.">
        <CountGrid items={[
          ["Likes", engagement.likes],
          ["Comments", engagement.comments],
          ["Shares", engagement.shares],
          ["Reposts", engagement.reposts],
        ]} />
      </Section>

      <Section title="Full content (evidence)" description="Exact text and media as stored, not a summary.">
        {post.imageUrl && <img src={mediaUrl(post.imageUrl)} alt="Post media" className="max-h-72 w-full rounded-lg bg-muted object-contain" />}
        {post.excerpt && <p className="text-sm font-medium text-muted-foreground">{post.excerpt}</p>}
        {/* In-app links in the evidence open in this drawer instead of
            navigating out of Admin (see handleContentLinkClick). */}
        <div onClick={onContentLinkClick} className="prose prose-sm max-w-none break-words dark:prose-invert" dangerouslySetInnerHTML={{ __html: safeHtml(post.content || "") }} />
        {post.externalUrl && <p className="break-all text-xs text-muted-foreground">External URL on this post: {post.externalUrl}</p>}
        {attachments.length > 0 && (
          <ul className="space-y-1 text-sm text-muted-foreground">
            {attachments.map((attachment, index) => (
              <li key={index} className="break-all rounded-md border border-border/70 px-3 py-2">
                {attachment.filename || attachment.mimeType || `Attachment ${index + 1}`}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={`Reports on this post (${data.reports?.length ?? 0})`}>
        {data.reports?.length ? (
          <ul className="space-y-2">
            {data.reports.map((report: any) => (
              <li key={report.id} className="rounded-lg bg-muted/30 p-3">
                <p className="break-words text-sm">{report.reason}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {adminLabel(report.category)} · {adminLabel(report.priority)} priority · {adminLabel(report.status)} · <Timestamp value={report.createdAt} mode="datetime" />
                </p>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No reports on this post.</p>}
      </Section>

      <Section title={`Comments (${engagement.comments ?? 0})`} description={data.commentsVisible ? "Latest 50, newest first." : "Comment bodies need the content-management permission (admins). Counts above still apply."}>
        {data.commentsVisible && (data.comments?.length ? (
          <ul className="space-y-2">
            {data.comments.map((comment: any) => (
              <li key={comment.id} className="rounded-lg border border-border/70 p-3">
                <button type="button" onClick={() => comment.authorId && onInspectUser(comment.authorId)} className="text-xs font-medium text-primary hover:underline">
                  {comment.authorDisplayName || `@${comment.authorUsername}`}
                </button>
                <span className="text-xs text-muted-foreground"> · <Timestamp value={comment.createdAt} mode="datetime" />{comment.parentCommentId ? " · reply" : ""}</span>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm">{comment.content}</p>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No comments on this post.</p>)}
      </Section>

      <Section title={t("ui.actions", "Actions")} description={isAdmin ? "Moderation controls for this post, without leaving Admin." : "Moderators can inspect this post; takedown and deletion need an admin."}>
        {isAdmin && !post.isDeleted && (
          <div className="flex flex-wrap gap-1.5">
            {(post.isPublished || post.moderationHiddenAt) && (
              <Button variant="outline" size="sm" className="h-8" disabled={busy !== null}
                onClick={() => void moderate("hidden", { hidden: !post.moderationHiddenAt }, post.moderationHiddenAt ? "Post restored" : "Post taken down")}>
                {post.moderationHiddenAt ? <Eye className="me-1.5 h-3.5 w-3.5" /> : <EyeOff className="me-1.5 h-3.5 w-3.5" />}
                {post.moderationHiddenAt ? t("ui.restoreVisibility", "Restore visibility") : t("ui.takeDown", "Take down")}
              </Button>
            )}
            <Button variant="outline" size="sm" className="h-8" disabled={busy !== null}
              onClick={() => void moderate("distribution", { distributionLimited: !post.distributionLimited }, post.distributionLimited ? "Distribution restored" : "Distribution limited")}>
              <Zap className="me-1.5 h-3.5 w-3.5" />{post.distributionLimited ? t("ui.restoreDistribution", "Restore distribution") : t("ui.limitDistribution", "Limit distribution")}
            </Button>
            {post.isPublished && !post.moderationHiddenAt && (
              <Button variant="outline" size="sm" className="h-8" disabled={busy !== null}
                onClick={() => void act("unpublish", () => fetchAdmin(`/api/admin/posts/${post.id}/unpublish`, { method: "PATCH", body: JSON.stringify({}) }), "Post unpublished")}>
                Unpublish
              </Button>
            )}
            <Button variant="destructive" size="sm" className="h-8" disabled={busy !== null}
              onClick={() => {
                if (window.confirm("Permanently delete this post? The post, its comments and reactions are removed. This cannot be undone.")) {
                  void act("delete", async () => {
                    await fetchAdmin(`/api/admin/posts/${post.id}`, { method: "DELETE" });
                    onDeleted();
                  }, "Post permanently deleted");
                }
              }}>
              <Trash2 className="me-1.5 h-3.5 w-3.5" />Delete permanently
            </Button>
          </div>
        )}
        {isAdmin && post.isDeleted && <p className="flex items-center gap-2 text-sm text-muted-foreground"><ShieldAlert className="h-4 w-4" />This post is deleted; no further actions apply.</p>}
      </Section>
    </div>
  );
}
