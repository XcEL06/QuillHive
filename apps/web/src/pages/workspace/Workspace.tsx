import { useEffect, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { AppLayout } from "@/components/layout/AppLayout";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Briefcase, Users2, Handshake, Store, Inbox, X } from "lucide-react";
import { JobsPanel } from "./JobsPanel";
import { TalentPanel } from "./TalentPanel";
import { CollaboratePanel } from "./CollaboratePanel";
import { ServicesPanel } from "./ServicesPanel";
import { ApplicationsPanel } from "./ApplicationsPanel";
import { BackButton } from "@/components/ui/BackButton";
import { useT } from "@/lib/i18n";
import { useFeature } from "@/lib/features";

const WORKSPACE_SAFETY_DISMISSED_KEY = "quillhive_workspace_safety_dismissed";

function hasDismissedSafetyNotice() {
  try {
    return window.sessionStorage.getItem(WORKSPACE_SAFETY_DISMISSED_KEY) === "true";
  } catch {
    return false;
  }
}

export default function Workspace() {
  const t = useT();
  const creatorIncomeEnabled = useFeature("creator_income_enabled");
  const search = useSearch();
  const [, setLocation] = useLocation();
  const params = new URLSearchParams(search);
  const [tab, setTab] = useState(params.get("tab") ?? "work");
  const [showSafetyNotice, setShowSafetyNotice] = useState(() => !hasDismissedSafetyNotice());

  useEffect(() => {
    const requestedTab = new URLSearchParams(search).get("tab") ?? "work";
    const validTab = ["work", "applications", "talent", "collaborate", ...(creatorIncomeEnabled ? ["services"] : [])].includes(requestedTab);
    setTab(validTab ? requestedTab : "work");
  }, [search, creatorIncomeEnabled]);

  const handleTabChange = (nextTab: string) => {
    setTab(nextTab);
    const params = new URLSearchParams(search);
    if (nextTab === "work") params.delete("tab");
    else params.set("tab", nextTab);
    setLocation(params.toString() ? `/workspace?${params.toString()}` : "/workspace");
  };

  const dismissSafetyNotice = () => {
    try {
      window.sessionStorage.setItem(WORKSPACE_SAFETY_DISMISSED_KEY, "true");
    } catch {
      // Keep the banner dismissible even when session storage is unavailable.
    }
    setShowSafetyNotice(false);
  };

  return (
    <AppLayout>
      <div className="w-full max-w-4xl mx-auto overflow-hidden px-4 py-6">
        <BackButton />
        <div className="mb-6">
          <h1 className="text-2xl font-bold tracking-tight">{t("workspace.title", "Workspace")}</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {t("workspace.subtitle", "Post when you need someone. Open to opportunities when you want to be found. Apply when you can help.")}
          </p>
        </div>

        {showSafetyNotice && (
          <div className="relative rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 pr-12 text-sm mb-4">
            <strong>{t("workspace.safetyTitle", "Stay safe on Workspace:")}</strong>{" "}
            {t("workspace.safetyBody", "QuillHive helps you find opportunities — we don't process or hold any payment made here. Never pay a fee to apply for work. Verify who you're working with, and report anything that feels wrong.")}
            <Link href="/safety" className="ml-1 underline">{t("common.learnMore", "Learn more")} →</Link>
            <button
              type="button"
              onClick={dismissSafetyNotice}
              aria-label={t("workspace.dismissSafety", "Dismiss Workspace safety notice")}
              title={t("common.dismiss", "Dismiss")}
              className="absolute right-3 top-3 rounded-md p-1 text-muted-foreground hover:bg-amber-500/10 hover:text-foreground transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <Tabs value={tab} onValueChange={handleTabChange}>
          <TabsList className={`w-full grid ${creatorIncomeEnabled ? "grid-cols-5" : "grid-cols-4"} mb-6`}>
            <TabsTrigger value="work" className="gap-1.5">
              <Briefcase className="w-4 h-4" />
              <span className="hidden sm:inline">{t("workspace.tabOpportunities", "Opportunities")}</span>
              <span className="sm:hidden">{t("workspace.tabWorkShort", "Work")}</span>
            </TabsTrigger>
            <TabsTrigger value="applications" className="gap-1.5">
              <Inbox className="w-4 h-4" />
              <span className="hidden sm:inline">Applications</span>
              <span className="sm:hidden">Applied</span>
            </TabsTrigger>
            <TabsTrigger value="talent" className="gap-1.5">
                <Users2 className="w-4 h-4" />
              <span className="hidden sm:inline">{t("workspace.tabFindTalent", "Find Talent")}</span>
                <span className="sm:hidden">{t("workspace.tabTalentShort", "Talent")}</span>
            </TabsTrigger>
            {creatorIncomeEnabled && (
              <TabsTrigger value="services" className="gap-1.5">
                <Store className="w-4 h-4" />
                <span className="hidden sm:inline">{t("workspace.tabServices", "Services")}</span>
                <span className="sm:hidden">{t("workspace.tabServicesShort", "Services")}</span>
              </TabsTrigger>
            )}
            <TabsTrigger value="collaborate" className="gap-1.5">
              <Handshake className="w-4 h-4" />
              <span className="hidden sm:inline">{t("workspace.tabCollaborate", "Collaborate")}</span>
              <span className="sm:hidden">{t("workspace.tabCollabShort", "Collab")}</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="work">
            <JobsPanel />
          </TabsContent>

          <TabsContent value="applications"><ApplicationsPanel /></TabsContent>

          <TabsContent value="talent"><TalentPanel /></TabsContent>

          {creatorIncomeEnabled && <TabsContent value="services"><ServicesPanel /></TabsContent>}

          <TabsContent value="collaborate">
            <CollaboratePanel />
          </TabsContent>
        </Tabs>
      </div>
    </AppLayout>
  );
}
