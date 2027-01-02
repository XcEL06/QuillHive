import { useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, BookOpen, ChevronRight, LogOut, Menu, MonitorCog, Search, X } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { adminLabel } from "./adminLabels";
import { useT } from "@/lib/i18n";

export type AdminTabKey = "dashboard" | "users" | "referrals" | "content" | "groups" | "opportunities" | "revenue" | "trust" | "chains" | "scheduled" | "features" | "settings" | "monitoring" | "languages" | "support" | "communications" | "spamReview" | "insights" | "master";
export type AdminNavItem = readonly [AdminTabKey, string, React.ComponentType<{ className?: string }>];


// One-line purpose for every section, shown under the page title so staff
// always know what a surface is for before touching anything in it.
export const ADMIN_SECTION_DESCRIPTIONS: Record<AdminTabKey, string> = {
  dashboard: "Platform health, growth and what needs attention first.",
  users: "Find any account, inspect it inline, and apply moderation actions.",
  referrals: "Who is bringing new members in, and through which invite codes.",
  content: "Posts and reports, inspect, take down, limit or delete content.",
  groups: "Group controls: visibility, archiving and feature switches.",
  opportunities: "Workspace listings awaiting review, approval or featuring.",
  revenue: "Boost and ad platform revenue and refunds, plus any creator payout records still needing settlement.",
  trust: "Trust scores, strikes, bans and the moderation queues.",
  chains: "Collaborative chains and their moderation state.",
  scheduled: "Posts waiting for their scheduled publish time.",
  features: "Platform feature switches. Changes apply immediately, everywhere.",
  settings: "Core platform settings for the whole service.",
  monitoring: "System health, recent events and the admin action log.",
  languages: "Supported languages and translation coverage.",
  support: "Member support tickets, replies and assignments.",
  communications: "Official announcements and direct notices to members.",
  spamReview: "Heuristic spam and scam flags waiting for a human decision.",
  insights: "Report patterns, internal notes and review queues.",
  master: "Super-admin inspection. Every sensitive read is audit-logged.",
};

interface AdminConsoleShellProps {
  groups: readonly { label: string; items: readonly AdminNavItem[] }[];
  activeTab: AdminTabKey;
  onSelectTab: (key: AdminTabKey) => void;
  currentUser: { role?: string; displayName?: string };
  children: ReactNode;
  onBackToApp: () => void;
  onLogout: () => void;
}

function initials(name: string) {
  return name.split(" ").map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "QH";
}

export default function AdminConsoleShell({ groups, activeTab, onSelectTab, currentUser, children, onBackToApp, onLogout }: AdminConsoleShellProps) {
  const t = useT();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [search, setSearch] = useState("");
  const allItems = groups.flatMap((group) => group.items);
  const active = allItems.find(([key]) => key === activeTab) ?? allItems[0];
  const filteredGroups = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return groups;
    return groups.map((group) => ({ ...group, items: group.items.filter(([, label]) => label.toLowerCase().includes(needle)) })).filter((group) => group.items.length > 0);
  }, [groups, search]);

  const selectTab = (key: AdminTabKey) => {
    onSelectTab(key);
    setSidebarOpen(false);
    setSearch("");
  };

  const navigation = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b border-border/70 px-4 py-4">
        <button onClick={() => onSelectTab("dashboard")} className="flex items-center gap-3 text-start">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground"><BookOpen className="h-4 w-4" /></span>
          <span><span className="block text-sm font-semibold tracking-tight">QuillHive</span><span className="block whitespace-nowrap text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground">{t("admin.nav.console", "Admin console")}</span></span>
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        <div className="relative mb-4">
          <Search className="pointer-events-none absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("admin.nav.jumpToSection", "Jump to a section")} className="min-h-10 h-10 sm:h-10 border-border/70 bg-muted/40 ps-9 text-sm" />
          {search && <button type="button" onClick={() => setSearch("")} className="absolute end-1 top-1 flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted" aria-label={t("saved.clearSearch", "Clear search")} title={t("saved.clearSearch", "Clear search")}><X className="h-4 w-4" /></button>}
        </div>
        <nav className="space-y-4">
          {filteredGroups.map((group) => (
            <div key={group.label}>
              <p className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">{group.label}</p>
              <div className="space-y-0.5">
                {group.items.map(([key, label, Icon]) => (
                  <button key={key} onClick={() => selectTab(key)} className={`group flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-start text-sm transition-colors ${activeTab === key ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"}`}>
                    <Icon className="h-4 w-4 shrink-0" /><span className="flex-1 truncate">{label}</span><ChevronRight className={`h-3.5 w-3.5 transition-opacity ${activeTab === key ? "opacity-100" : "opacity-0 group-hover:opacity-50"}`} />
                  </button>
                ))}
              </div>
            </div>
          ))}
        </nav>
      </div>
      <div className="mt-auto border-t border-border/70 p-3">
        <div className="mb-3 rounded-lg border border-border/70 bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">{t("ui.operationsWorkspace", "Operations workspace")}</div>
        <button type="button" onClick={() => { setSidebarOpen(false); onBackToApp(); }} className="flex min-h-11 w-full items-center gap-2 rounded-lg border border-border/70 bg-background px-3 text-sm font-medium transition-colors hover:bg-muted hover:text-foreground"><ArrowLeft className="h-4 w-4 shrink-0" /> {t("admin.nav.backToApp", "Back to QuillHive")}</button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-muted/20 text-foreground">
      <aside className="fixed inset-y-0 start-0 z-30 hidden w-60 border-e border-border/70 bg-background md:block">{navigation}</aside>
      <Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
        <SheetContent side="left" className="w-60 p-0"><SheetHeader className="sr-only"><SheetTitle>{t("ui.adminNavigation", "Admin navigation")}</SheetTitle></SheetHeader>{navigation}</SheetContent>
      </Sheet>
      <main className="md:ps-60">
        <header className="sticky top-0 z-20 border-b border-border/70 bg-background/85 backdrop-blur-xl">
          <div className="flex min-h-14 items-center justify-between gap-3 px-3 py-2 sm:px-4 lg:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <button type="button" onClick={() => setSidebarOpen(true)} className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted md:hidden" aria-label={t("ui.openAdminNavigation", "Open admin navigation")} title={t("ui.openAdminNavigation", "Open admin navigation")}><Menu className="h-5 w-5" /></button>
              <div className="min-w-0"><div className="flex min-w-0 items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground"><span className="shrink-0 whitespace-nowrap">{t("nav.admin", "Admin")}</span><ChevronRight className="h-3 w-3 shrink-0" /><span className="min-w-0 truncate text-foreground">{active[1]}</span></div><h1 className="truncate text-base font-semibold tracking-tight sm:text-lg">{active[1]}</h1><p className="hidden truncate text-xs text-muted-foreground sm:block">{ADMIN_SECTION_DESCRIPTIONS[activeTab]}</p></div>
            </div>
            <div className="flex shrink-0 items-center gap-2 sm:gap-4">
              <button type="button" onClick={onBackToApp} aria-label={t("admin.nav.backToApp", "Back to QuillHive")} title={t("admin.nav.backToApp", "Back to QuillHive")} className="flex min-h-10 items-center gap-1.5 rounded-lg border border-border/70 bg-background px-2.5 text-xs font-medium transition-colors hover:bg-muted sm:px-3 sm:text-sm"><ArrowLeft className="h-4 w-4 shrink-0" /><span className="hidden whitespace-nowrap min-[420px]:inline">{t("admin.nav.backToApp", "Back to QuillHive")}</span></button>
              <div className="hidden items-center gap-2 rounded-full border border-border/70 bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground lg:flex">{t("ui.adminWorkspace", "Admin workspace")}</div>
              <div className="hidden items-center gap-2 text-xs text-muted-foreground lg:flex"><MonitorCog className="h-4 w-4" />{t("ui.operationsConsole", "Operations console")}</div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild><button type="button" aria-label={t("ui.moreActionsFor", "More actions for {{v1}}", { v1: currentUser.displayName || t("ui.administrator", "Administrator") })} title={t("ui.moreActionsFor", "More actions for {{v1}}", { v1: currentUser.displayName || t("ui.administrator", "Administrator") })} className="flex items-center gap-2 rounded-lg p-1.5 text-start hover:bg-muted"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-xs font-semibold text-primary">{initials(currentUser.displayName || "Administrator")}</span><span className="hidden max-w-32 truncate text-sm font-medium sm:block">{currentUser.displayName || t("ui.administrator", "Administrator")}</span><ChevronRight className="hidden h-3.5 w-3.5 rotate-90 text-muted-foreground sm:block" /></button></DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52"><div className="px-2 py-2"><p className="text-sm font-medium">{currentUser.displayName || t("ui.administrator", "Administrator")}</p><p className="text-xs text-muted-foreground">{adminLabel(currentUser.role, "Staff")}</p></div><DropdownMenuSeparator /><DropdownMenuItem onClick={onBackToApp}><ArrowLeft className="me-2 h-4 w-4" />{t("admin.nav.backToApp", "Back to QuillHive")}</DropdownMenuItem><DropdownMenuItem onClick={onLogout}><LogOut className="me-2 h-4 w-4" />{t("admin.nav.signOut", "Sign out")}</DropdownMenuItem></DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </header>
        <div className="mx-auto w-full min-w-0 max-w-[1680px] space-y-4 overflow-x-clip p-3 sm:p-4 lg:p-6">
          <p className="text-xs text-muted-foreground sm:hidden">{ADMIN_SECTION_DESCRIPTIONS[activeTab]}</p>
          {children}
        </div>
      </main>
    </div>
  );
}
