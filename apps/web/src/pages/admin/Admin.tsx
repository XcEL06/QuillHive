import { useEffect, useState, type ReactElement } from "react";
import { Redirect, useLocation, useSearch } from "wouter";
import {
  Activity, BarChart3, BookOpen, Gauge, Languages, LayoutDashboard, MessageSquare, Send,
  ListTodo, Settings, Shield, ToggleRight, Users, SearchCheck, Crown, CircleDollarSign, ClipboardList,
} from "lucide-react";
import { useAuthStore } from "@/store/auth";
import { useT } from "@/lib/i18n";
import { getStoredToken } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import AdminDashboard from "./components/AdminDashboard";
import AdminUsers from "./components/AdminUsers";
import AdminReferrals from "./components/AdminReferrals";
import AdminContent from "./components/AdminContent";
import AdminRevenue from "./components/AdminRevenue";
import AdminTrust from "./components/AdminTrust";
import AdminChains from "./components/AdminChains";
import AdminScheduled from "./components/AdminScheduled";
import AdminFeatureFlags from "./components/AdminFeatureFlags";
import AdminSettings from "./components/AdminSettings";
import AdminMonitoring from "./components/AdminMonitoring";
import AdminLanguages from "./components/AdminLanguages";
import AdminSupport from "./components/AdminSupport";
import AdminCommunications from "./components/AdminCommunications";
import AdminGroups from "./components/AdminGroups";
import AdminMaster from "./components/AdminMaster";
import AdminSpamReview from "./components/AdminSpamReview";
import AdminOpportunities from "./components/AdminOpportunities";
import AdminInsights from "./components/AdminInsights";
import AdminConsoleShell, { type AdminNavItem, type AdminTabKey } from "./components/AdminConsoleShell";
import type { AdminProps } from "./components/types";

const ADMIN_GROUPS: readonly { label: string; items: readonly AdminNavItem[] }[] = [
  { label: "overview", items: [["dashboard", "dashboard", LayoutDashboard]] },
  { label: "peopleGrowth", items: [["users", "users", Users], ["referrals", "referrals", BarChart3]] },
  { label: "contentCommunity", items: [["content", "content", BookOpen], ["groups", "groups", Users], ["opportunities", "opportunities", ClipboardList]] },
  { label: "trustSafety", items: [["trust", "trust", Shield], ["spamReview", "spamReview", SearchCheck], ["insights", "insights", ClipboardList]] },
  { label: "support", items: [["support", "supportTickets", MessageSquare], ["communications", "communications", Send]] },
  { label: "revenue", items: [["revenue", "revenuePayments", CircleDollarSign]] },
  { label: "publishing", items: [["chains", "chains", ListTodo], ["scheduled", "scheduled", Gauge]] },
  { label: "featureFlags", items: [["features", "flags", ToggleRight]] },
  { label: "system", items: [["monitoring", "monitoring", Activity], ["settings", "settings", Settings], ["languages", "languages", Languages]] },
  { label: "restricted", items: [["master", "master", Crown]] },
];

const VALID_ADMIN_TABS = new Set<AdminTabKey>(["dashboard", "users", "referrals", "content", "groups", "opportunities", "revenue", "trust", "chains", "scheduled", "features", "settings", "monitoring", "languages", "support", "communications", "spamReview", "insights", "master"]);

// Section visibility mirrors the API permission matrix: moderators only
// get the moderation surfaces their permissions actually allow, instead
// of tabs that load into 403 errors. Admins get everything except the
// super-admin-only master viewer and announcements.
const MODERATOR_SECTIONS = new Set<AdminTabKey>(["users", "content", "trust"]);
const SUPER_ADMIN_SECTIONS = new Set<AdminTabKey>(["master", "communications"]);

export function canViewAdminSection(role: string | undefined, section: AdminTabKey): boolean {
  if (role === "super_admin") return true;
  if (role === "admin") return !SUPER_ADMIN_SECTIONS.has(section);
  if (role === "moderator") return MODERATOR_SECTIONS.has(section);
  return false;
}

export default function Admin({ initialTab }: { initialTab?: AdminTabKey }) {
  const t = useT();
  const { user, logout } = useAuthStore();
  const [, setLocation] = useLocation();
  const search = useSearch();
  const { toast } = useToast();
  const role = (user as { role?: string } | null)?.role;
  const canViewSection = (section: AdminTabKey) => canViewAdminSection(role, section);
  const fallbackTab: AdminTabKey = role === "moderator" ? "trust" : "dashboard";
  const requestedTab = new URLSearchParams(search).get("section");
  const initialSection = initialTab ?? (requestedTab && VALID_ADMIN_TABS.has(requestedTab as AdminTabKey) ? requestedTab as AdminTabKey : "dashboard");
  const [activeTab, setActiveTab] = useState<AdminTabKey>(initialSection);
  const visibleTab = canViewSection(activeTab) ? activeTab : fallbackTab;
  useEffect(() => {
    if (!user) return;
    if (initialTab) {
      const nextTab = canViewSection(initialTab) ? initialTab : fallbackTab;
      setActiveTab(nextTab);
      if (nextTab !== initialTab) setLocation("/admin");
      return;
    }
    const section = new URLSearchParams(search).get("section");
    if (section && VALID_ADMIN_TABS.has(section as AdminTabKey)) {
      const requestedSection = section as AdminTabKey;
      const nextTab = canViewSection(requestedSection) ? requestedSection : fallbackTab;
      setActiveTab(nextTab);
      if (nextTab !== requestedSection) setLocation("/admin");
    }
  }, [initialTab, role, search, setLocation, user]);
  if (!user || !["moderator", "admin", "super_admin"].includes(role ?? "")) {
    return <Redirect replace to="/" />;
  }

  const currentUser = {
    id: Number((user as { id?: number }).id),
    role,
    displayName: (user as { displayName?: string }).displayName,
  };
  const navGroups = ADMIN_GROUPS.map((group) => ({
    label: t(`admin.nav.${group.label}`, group.label),
    items: group.items
      .filter(([key]) => canViewSection(key))
      .map(([key, label, Icon]) => [key, t(`admin.nav.${label}`, label), Icon] as AdminNavItem),
  })).filter((group) => group.items.length > 0);
  const selectSection = (section: AdminTabKey) => {
    setActiveTab(section);
    setLocation(section === "dashboard" ? "/admin" : `/admin?section=${encodeURIComponent(section)}`);
  };
  const props: AdminProps = { token: getStoredToken(), toast, currentUser };
  const panels: Record<string, ReactElement> = {
    dashboard: <AdminDashboard {...props} />,
    users: <AdminUsers {...props} />,
    referrals: <AdminReferrals {...props} />,
    content: <AdminContent {...props} />,
    groups: <AdminGroups {...props} />,
    revenue: <AdminRevenue {...props} />,
    trust: <AdminTrust {...props} />,
    chains: <AdminChains {...props} />,
    scheduled: <AdminScheduled {...props} />,
    features: <AdminFeatureFlags {...props} />,
    settings: <AdminSettings {...props} />,
    monitoring: <AdminMonitoring {...props} />,
    languages: <AdminLanguages {...props} />,
    support: <AdminSupport {...props} />,
    communications: <AdminCommunications {...props} />,
    spamReview: <AdminSpamReview {...props} />,
    opportunities: <AdminOpportunities {...props} />,
    insights: <AdminInsights {...props} />,
    master: <AdminMaster {...props} />,
  };

  // Leaving Admin is an in-app route change to Home: the router base
  // and the signed-in session are preserved (no full reload, no new
  // tab), and it pushes history so Back returns to this admin section.
  const backToApp = () => setLocation("/");
  const signOut = () => { logout(); setLocation("/"); };

  return (
    <AdminConsoleShell
      groups={navGroups}
      activeTab={visibleTab}
      onSelectTab={selectSection}
      currentUser={currentUser}
      onBackToApp={backToApp}
      onLogout={signOut}
    >
      {panels[visibleTab]}
    </AdminConsoleShell>
  );
}