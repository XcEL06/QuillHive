import { useEffect, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { AppLayout } from "@/components/layout/AppLayout";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Briefcase, Users2, Handshake, Store, Inbox, Star, X, DoorOpen } from "lucide-react";
import { JobsPanel } from "./JobsPanel";
import { TalentPanel } from "./TalentPanel";
import { CollaboratePanel } from "./CollaboratePanel";
import { ServicesPanel } from "./ServicesPanel";
import { ApplicationsPanel } from "./ApplicationsPanel";
import { RoomsPanel } from "./RoomsPanel";
import { PendingReviews } from "@/components/reviews/PendingReviews";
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

/**
 * Every Workspace section, in tab order, with the plain-English meaning
 * shown under the tab bar. Keep label + description together so a new
 * section can never ship without explaining itself.
 */
const SECTIONS = [
  {
    value: "work",
    icon: Briefcase,
    labelKey: "workspace.tabOpportunities",
    label: "Opportunities",
    descriptionKey: "workspace.sectionWork",
    description: "Work people need done. Apply if you can help, or post your own opportunity to find someone.",
  },
  {
    value: "applications",
    icon: Inbox,
    labelKey: "workspace.tabApplications",
    label: "Applications",
    descriptionKey: "workspace.sectionApplications",
    description: "Applications you sent, and people who applied to your opportunities. Accept, reject, withdraw, or confirm completed work here.",
  },
  {
    value: "talent",
    icon: Users2,
    labelKey: "workspace.tabFindTalent",
    label: "Find Talent",
    descriptionKey: "workspace.sectionTalent",
    description: "People open to work. Search by skill and message someone, or set your own availability so others can find you.",
  },
  {
    value: "services",
    icon: Store,
    labelKey: "workspace.tabServices",
    label: "Services",
    descriptionKey: "workspace.sectionServices",
    description: "Fixed-price offers from creators. Buy a service, request a commission, or list your own service for others to buy.",
  },
  {
    value: "reviews",
    icon: Star,
    labelKey: "workspace.tabReviews",
    label: "Reviews",
    descriptionKey: "workspace.sectionReviews",
    description: "Rate people after completed work, and see the reviews others have left for you.",
  },
  {
    value: "collaborate",
    icon: Handshake,
    labelKey: "workspace.tabCollaborate",
    label: "Collaborate",
    descriptionKey: "workspace.sectionCollaborate",
    description: "Requests to work together, sent to you or by you. Accept, decline, or make a counter-offer.",
  },
  {
    value: "rooms",
    icon: DoorOpen,
    labelKey: "workspace.tabRooms",
    label: "Rooms",
    descriptionKey: "workspace.sectionRooms",
    description: "Private shared spaces for accepted collaborations: the brief, members, tasks and messages in one place.",
  },
] as const;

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
    const validTab = ["work", "applications", "talent", "collaborate", "reviews", "rooms", ...(creatorIncomeEnabled ? ["services"] : [])].includes(requestedTab);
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
      <div className="mx-auto w-full max-w-4xl overflow-hidden px-4 py-5 sm:px-6 sm:py-6">
        <BackButton />
        <div className="mb-5 mt-3">
          <h1 className="text-2xl font-bold tracking-tight">{t("workspace.title", "Workspace")}</h1>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            {t("workspace.subtitle", "Find work, hire help, and manage collaborations, all in one place.")}
          </p>
        </div>

        {showSafetyNotice && (
          <div className="relative mb-5 rounded-xl border border-amber-500/30 bg-amber-500/5 p-5 pr-12 text-sm leading-relaxed sm:p-6 sm:pr-14">
            <strong>{t("workspace.safetyTitle", "Stay safe on Workspace:")}</strong>{" "}
            {creatorIncomeEnabled
              ? t("workspace.safetyBody", "Never pay a fee to apply for work. For paid service purchases in Workspace, you pay QuillHive through the payment gateway and the creator's earnings stay pending in QuillHive's ledger (not third-party escrow) until you complete the work; other payment arrangements are between you and the other party. Verify who you're working with, and report anything that feels wrong.")
              : t("workspace.safetyBodyEarningsOff", "Never pay a fee to apply for work. QuillHive does not hold Workspace earnings right now: paid service checkout is switched off, so arrange any payment directly with the other party. Verify who you are working with, keep records, and report anything that feels wrong.")}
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
          {/* Full labels, horizontally scrollable on phones, never squeezed
              into unreadable abbreviations at 360px. */}
          <TabsList
            aria-label={t("workspace.sectionsLabel", "Workspace sections")}
            className="mb-5 flex h-auto w-full justify-start gap-1.5 overflow-x-auto p-1.5"
          >
            {SECTIONS.filter((section) => creatorIncomeEnabled || section.value !== "services").map((section) => {
              const Icon = section.icon;
              return (
                <TabsTrigger key={section.value} value={section.value} className="min-h-11 shrink-0 gap-2 px-3.5">
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {t(section.labelKey, section.label)}
                </TabsTrigger>
              );
            })}
          </TabsList>

          {/* Plain-English guide for the open section: what it is, who it
              is for, and what to do there. */}
          {(() => {
            const active = SECTIONS.find((section) => section.value === tab) ?? SECTIONS[0];
            return (
              <div className="mb-5 rounded-xl border border-border bg-card p-5 sm:p-6">
                <h2 className="text-base font-semibold">{t(active.labelKey, active.label)}</h2>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{t(active.descriptionKey, active.description)}</p>
              </div>
            );
          })()}

          <TabsContent value="work">
            <JobsPanel />
          </TabsContent>

          <TabsContent value="applications"><ApplicationsPanel /></TabsContent>

          <TabsContent value="talent"><TalentPanel /></TabsContent>

          {creatorIncomeEnabled && <TabsContent value="services"><ServicesPanel /></TabsContent>}

          <TabsContent value="reviews"><PendingReviews /></TabsContent>

          <TabsContent value="collaborate">
            <CollaboratePanel />
          </TabsContent>

          <TabsContent value="rooms">
            <RoomsPanel />
          </TabsContent>
        </Tabs>
      </div>
    </AppLayout>
  );
}
