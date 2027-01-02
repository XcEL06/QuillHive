import { useEffect, useState } from "react";
import { BadgeCheck, Eye, Search, Star, Users } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { AdminProps } from "./types";
import { AdminOverviewStats } from "./AdminOverviewStats";
import { useAdminFetch } from "../hooks/useAdminFetch";
import { adminLabel } from "./adminLabels";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import AdminActionMenu from "./AdminActionMenu";
import { useT } from "@/lib/i18n";

interface GroupRow {
  id: number;
  slug: string;
  name: string;
  type: string;
  description?: string | null;
  category?: string;
  privacy?: string;
  creatorId?: number;
  tags?: string[];
  rules?: string[];
  memberCount?: number;
  features?: { eventsEnabled?: boolean };
  isVerified?: boolean;
  isPromoted?: boolean;
  promotedUntil?: string | null;
  isAnnouncementOnly?: boolean;
  requireApprovalFirstThree?: boolean;
  requireApprovalAll?: boolean;
  createdAt?: string;
  isArchived: boolean;
  isDeleted: boolean;
}

export default function AdminGroups({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [groups, setGroups] = useState<GroupRow[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);

  useEffect(() => {
    let active = true;
    void fetchAdmin("/api/admin/groups")
      .then(data => { if (active) setGroups(Array.isArray(data.groups) ? data.groups : []); })
      .catch(error => toast({ title: t("ui.couldNotLoadGroups", "Could not load groups"), description: error.message, variant: "destructive" }))
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [fetchAdmin, toast]);

  const groupAction = async (group: GroupRow, action: "verify" | "promote" | "unpromote") => {
    const consequence = action === "verify"
      ? group.isVerified ? t("admin.removeVerificationFromItsVerifiedBadge", "Remove verification from {{v1}}? Its verified badge disappears immediately.", { v1: group.name }) : t("admin.verifyItGainsAVerifiedBadge", "Verify {{v1}}? It gains a verified badge users can see.", { v1: group.name })
      : action === "promote" ? t("admin.promoteFor30DaysItIs", "Promote {{v1}} for 30 days? It is surfaced ahead of unpromoted groups.", { v1: group.name }) : t("admin.removePromotionFromItReturnsTo", "Remove promotion from {{v1}}? It returns to normal ranking immediately.", { v1: group.name });
    if (!window.confirm(consequence)) return;
    try {
      const body = action === "verify" ? { isVerified: !group.isVerified } : {};
      await fetchAdmin(`/api/admin/groups/${group.id}/${action}`, { method: "PATCH", body: JSON.stringify(body) });
      setGroups(current => current.map(item => item.id !== group.id ? item : {
        ...item,
        ...(action === "verify" ? { isVerified: !group.isVerified } : {}),
        ...(action === "promote" ? { isPromoted: true } : {}),
        ...(action === "unpromote" ? { isPromoted: false } : {}),
      }));
      toast({ title: action === "verify" ? (group.isVerified ? "Group unverified" : "Group verified") : action === "promote" ? "Group promoted for 30 days" : "Group promotion removed" });
    } catch (error) {
      toast({ title: t("ui.couldNotUpdateGroup", "Could not update group"), description: error instanceof Error ? error.message : "Request failed", variant: "destructive" });
    }
  };

  const filtered = groups.filter(group => `${group.name} ${group.slug}`.toLowerCase().includes(search.trim().toLowerCase()));
  const activeGroups = groups.filter(group => !group.isArchived && !group.isDeleted).length;
  const archivedGroups = groups.filter(group => group.isArchived).length;
  const deletedGroups = groups.filter(group => group.isDeleted).length;
  return <section className="space-y-5">
    <AdminOverviewStats items={[
      { label: t("ui.groupsLoaded", "Groups loaded"), value: groups.length, detail: t("ui.latestRecordsReturnedByTheAdmin", "Latest records returned by the admin API") },
      { label: t("ui.activeGroups", "Active groups"), value: activeGroups, detail: t("ui.notArchivedOrDeleted", "Not archived or deleted") },
      { label: t("ui.archived", "Archived"), value: archivedGroups },
      { label: t("ui.deleted", "Deleted"), value: deletedGroups },
    ]} />
    <header className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-base font-semibold sm:text-lg">{t("ui.groupControls", "Group controls")}</h2><p className="mt-1 text-sm text-muted-foreground">{t("admin.openAnyGroupToInspectIt", "Open any group to inspect it here in Admin. Group Events is not available yet, so its switch is disabled until the feature exists.")}</p></div><div className="relative w-full sm:w-72"><Search className="absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" /><Input value={search} onChange={event => setSearch(event.target.value)} placeholder={t("ui.searchGroups", "Search groups")} className="ps-9" /></div></header>
    <div className="divide-y divide-border border-y border-border">
      {loading ? <p className="py-8 text-center text-sm text-muted-foreground">{t("ui.loadingGroups", "Loading groups...")}</p> : filtered.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{t("ui.noGroupsFound", "No groups found.")}</p> : filtered.map(group => <div key={group.id} className="flex flex-wrap items-center justify-between gap-4 py-4">
        <div className="flex min-w-0 items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"><Users className="h-4 w-4" /></span><div className="min-w-0"><button type="button" onClick={() => setInspectTarget({ kind: "group", id: group.id, snapshot: group })} aria-label={t("admin.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: group.name })} className="block max-w-full truncate text-start text-sm font-semibold hover:underline">{group.name}</button><p className="truncate text-xs text-muted-foreground">{adminLabel(group.type)} · {group.slug}{group.isArchived ? t("ui.archived_f087b8", "· Archived") : ""}{group.isDeleted ? t("ui.deleted_76ad52", "· Deleted") : ""}</p></div></div>
        <div className="flex flex-wrap items-center gap-1.5">
          <label className="me-1 flex items-center gap-2 text-xs text-muted-foreground" title={t("ui.groupEventsAreNotYetAvailable", "Group events are not yet available")}><span>{t("ui.eventsNotYetAvailable", "Events (not yet available)")}</span><Switch checked={Boolean(group.features?.eventsEnabled)} disabled aria-label={`${t("ui.groupEventsAreNotYetAvailable", "Group events are not yet available")}: ${group.name}`} /></label>
          <button type="button" onClick={() => setInspectTarget({ kind: "group", id: group.id, snapshot: group })} aria-label={t("admin.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: group.name })} title={t("admin.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: group.name })} className="flex h-8 items-center gap-1 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted"><Eye className="h-3.5 w-3.5" aria-hidden="true" />{t("admin.inspect", "Inspect")}</button>
          <AdminActionMenu subject={group.name} actions={[
            { key: "verify", label: group.isVerified ? t("ui.unverify", "Unverify") : t("ui.verify", "Verify"), icon: BadgeCheck, onSelect: () => void groupAction(group, "verify") },
            { key: "promote", label: group.isPromoted ? t("ui.unpromote", "Unpromote") : t("ui.promote", "Promote"), icon: Star, onSelect: () => void groupAction(group, group.isPromoted ? "unpromote" : "promote") },
          ]} />
        </div>
      </div>)}
    </div>
    <p className="text-xs text-muted-foreground">{t("ui.groupEventsHasNoFeatureBehind", "Group Events has no feature behind it yet; the switch will be enabled when Events ships.")}</p>
    <AdminInspectDrawer target={inspectTarget} onClose={() => setInspectTarget(null)} token={token} toast={toast} currentUser={currentUser} />
  </section>;
}
