import { useState, useCallback, useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePageTitle } from "@/hooks/usePageTitle";
import { Link, useLocation, useSearch } from "wouter";
import {
  Compass, PenLine, MessageCircle, User as UserIcon,
  Bell, Moon, Sun, LogOut, Briefcase, Film, Settings, ShieldCheck,
  BarChart3, BookOpen, Users, Handshake, Home, TrendingUp, Images,
  Bookmark, FileText, Sparkles, Megaphone, Link2, LifeBuoy, Archive,
  Network as NetworkIcon, Layers, LayoutTemplate, Wallet,
} from "lucide-react";
import { useAuthStore } from "@/store/auth";
import { useTheme } from "@/hooks/use-theme";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuTrigger, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { getInitials } from "@/lib/utils";
import { useSocketEvent, useSocketConnection } from "@/hooks/useSocket";
import { useT } from "@/lib/i18n";
import { StrikesBanner } from "@/components/StrikesBanner";
import { usePushNotifications } from "@/hooks/usePushNotifications";
import { useRealtimeNotifications } from "@/hooks/useRealtimeNotifications";
import { CreateTypeSelector } from "@/components/compose/CreateTypeSelector";
import { GlobalSearch } from "@/components/search/GlobalSearch";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { useFeature } from "@/lib/features";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { RouteProgress } from "./RouteProgress";
import { PageContainer } from "@/components/layout/PageContainer";
import { apiFetch, mediaUrl } from "@/lib/api";
import { trustLevelLabel } from "@/components/trust/TrustBadge";
import { AiBadge } from "@/components/trust/AiBadge";

interface AppLayoutProps {
  children: React.ReactNode;
  publicPage?: boolean;
}

// Mobile bottom nav (Emmanuel: navigation down shown well;
// Profile is already in the dropdown and Notifications are in
// the top header, so neither duplicates here — Groups takes the
// slot): Home, Network, Create (centre), Groups, Workspace.
// Explore stays reachable via header search and the account
// menu on phones; desktop sidebar keeps Explore.
const MOBILE_PRIMARY: Array<{
  href: string;
  icon: typeof Home;
  labelKey: string;
  label: string;
}> = [
  { href: "/", icon: Home, labelKey: "nav.home", label: "Home" },
  { href: "/network", icon: NetworkIcon, labelKey: "nav.network", label: "Network" },
  { href: "__create__", icon: PenLine, labelKey: "nav.create", label: "Create" },
  { href: "/groups", icon: Users, labelKey: "nav.groups", label: "Groups" },
  { href: "/workspace", icon: Briefcase, labelKey: "nav.workspace", label: "Workspace" },
];

export function AppLayout({ children, publicPage = false }: AppLayoutProps) {
  const motionEnabled = useFeature("motion_enabled");
  const chainsEnabled = useFeature("chains_enabled");
  const galleryEnabled = useFeature("gallery_enabled");
  const adsEnabled = useFeature("ads_enabled");
  const boostEnabled = useFeature("boost_enabled");
  const seriesEnabled = useFeature("series_enabled");
  const referralProgramEnabled = useFeature("referral_program_enabled");
  const profileCvEnabled = useFeature("profile_cv_enabled");
  const profileCvPremiumOnly = useFeature("profile_cv_premium_only");
  const creatorIncomeEnabled = useFeature("creator_income_enabled");
  const search = useSearch();
  const [location, navigate] = useLocation();
  const { user, logout } = useAuthStore();
  const canAccessStudio = !!user && motionEnabled && ["admin", "super_admin"].includes((user as any)?.role ?? "");
  const { theme, toggleTheme } = useTheme();
  const queryClient = useQueryClient();
  const [liveMessageCount, setLiveMessageCount] = useState(0);
  const [baseMessageCount, setBaseMessageCount] = useState(0);
  const wasInMessagesRef = useRef(location.startsWith("/messages"));
  const [trustInfo, setTrustInfo] = useState<{ tier?: string | null; creatorLevel?: string | null; uti?: number | null; isAi?: boolean } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const t = useT();

  useKeyboardShortcuts({
    onOpenCreate: () => setCreateOpen(true),
    onFocusSearch: () => {
      document.getElementById("global-search")?.focus();
    },
  });

  useRealtimeNotifications();

  useEffect(() => {
    if (!user) return;
    apiFetch("/api/trust/me")
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setTrustInfo(d); })
      .catch(() => {});
  }, [user?.id]);

  useEffect(() => {
    if (!user) return;
    // apiFetch: API origin + fresh token (a relative fetch with a captured
    // token 404'd in production and went stale after 15 minutes).
    apiFetch("/api/messages/unread-count")
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (typeof d?.count === "number") setBaseMessageCount(d.count); })
      .catch(() => {});
  }, [user?.id]);

  useEffect(() => {
    if (location.startsWith("/messages")) { setLiveMessageCount(0); setBaseMessageCount(0); }
  }, [location]);

  useEffect(() => {
    const isInMessages = location.startsWith("/messages");
    const justLeftMessages = wasInMessagesRef.current && !isInMessages;
    wasInMessagesRef.current = isInMessages;
    if (!justLeftMessages || !user) return;

    let active = true;
    void apiFetch("/api/messages/unread-count")
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (active && typeof data?.count === "number") setBaseMessageCount(data.count);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [location, user?.id]);

  useSocketConnection();
  usePushNotifications();

  const { data: unreadNotificationData } = useQuery({
    queryKey: ["/api/notifications/count"],
    enabled: !!user,
    refetchOnWindowFocus: true,
    refetchInterval: 5 * 60_000,
    queryFn: async ({ signal }) => {
      const response = await apiFetch("/api/notifications/count", { signal });
      if (!response.ok) throw new Error("Could not load unread alert count.");
      return response.json() as Promise<{ unread: number }>;
    },
  });
  const unreadNotifCount = unreadNotificationData?.unread ?? 0;
  const unreadMessageCount = baseMessageCount + liveMessageCount;

  usePageTitle(undefined, unreadNotifCount > 0 ? unreadNotifCount : undefined);

  useSocketEvent<{ type: string }>("notification:new", useCallback((data) => {
    if (data.type === "message") {
      if (!location.startsWith("/messages")) setLiveMessageCount(prev => prev + 1);
    } else {
      void queryClient.invalidateQueries({ queryKey: ["/api/notifications/count"] });
    }
  }, [location, queryClient]));

  const isActive = (href: string, exact?: boolean) => {
    if (href === "__create__") return false;
    const [path, query] = href.split("?");
    if (query) {
      // e.g. Exchange = /workspace?tab=collaborate: active only on that tab.
      return location === path && new URLSearchParams(search).get("tab") === new URLSearchParams(query).get("tab");
    }
    if (path === "/workspace" && location === "/workspace") {
      // Plain Workspace is not active while the Exchange tab is showing.
      return new URLSearchParams(search).get("tab") !== "collaborate";
    }
    return exact ? location === path : location === path || location.startsWith(`${path}/`);
  };

  const handleNavClick = (href: string) => {
    if (href === "__create__") { setCreateOpen(true); return; }
    if (href === "/messages") { setLiveMessageCount(0); setBaseMessageCount(0); }
  };

  const isAdminUser = ["admin", "super_admin"].includes((user as any)?.role ?? "");
  const NAV_ITEMS = [
    { href: "/", icon: Home, label: t("nav.home", "Home"), exact: true },
    { href: "/explore", icon: Compass, label: t("nav.explore", "Explore") },
    { href: "/trending", icon: TrendingUp, label: t("nav.trending", "Trending") },
    ...(galleryEnabled ? [{ href: "/gallery", icon: Images, label: t("nav.gallery", "Gallery") }] : []),
    ...(seriesEnabled ? [{ href: "/series", icon: Layers, label: t("nav.series", "Series") }] : []),
    { href: "/network", icon: NetworkIcon, label: t("nav.network", "Network") },
    // Notifications: header bell beside Messages only — not sidebar,
    // not dropdown, not bottom nav (Emmanuel).
    { href: "__create__", icon: PenLine, label: t("nav.create", "Create"), primary: true },
    ...(canAccessStudio ? [{ href: "/motion", icon: Film, label: t("nav.studio", "Studio") }] : []),
    ...(isAdminUser ? [{ href: "/carousel", icon: LayoutTemplate, label: t("nav.carousel", "Carousel") }] : []),
    { href: "/groups", icon: Users, label: t("nav.groups", "Groups") },
    { href: "/workspace", icon: Briefcase, label: t("nav.workspace", "Workspace") },
    { href: "/workspace?tab=collaborate", icon: Handshake, label: t("nav.exchange", "Exchange") },
    { href: "/library", icon: BookOpen, label: t("nav.library", "Library") },
    { href: "/saved", icon: Bookmark, label: t("nav.saved", "Saved") },
    { href: "/archive", icon: Archive, label: t("nav.archive", "Archive") },
  ];
  const avatarUrl = mediaUrl(user?.avatarUrl);

  const SidebarNavItem = ({ item }: { item: (typeof NAV_ITEMS)[0] }) => {
    const Icon = item.icon;
    const active = isActive(item.href, item.exact);
    const isCreate = item.href === "__create__";

    if (isCreate) {
      return (
        <button
          onClick={() => setCreateOpen(true)}
          className="flex min-h-10 items-center gap-3 px-3 py-2 rounded-lg w-full text-start bg-primary text-primary-foreground hover:bg-primary/90 font-semibold transition-all"
        >
          <Icon className="w-5 h-5 shrink-0" />
          <span className="text-sm">{item.label}</span>
        </button>
      );
    }
    return (
      <Link
        href={item.href}
        onClick={() => handleNavClick(item.href)}
        className={`relative flex min-h-10 items-center gap-3 px-3 py-2 rounded-lg w-full transition-all ${
          active ? "bg-primary/10 text-primary font-semibold" : "text-muted-foreground hover:bg-muted hover:text-foreground"
        }`}
      >
        <Icon className="w-5 h-5 shrink-0" />
        <span className="text-sm">{item.label}</span>
      </Link>
    );
  };

  if (publicPage) {
    return (
      <div className="min-h-screen bg-background text-foreground">
      <a href="#main-content" className="skip-to-content">{t("common.skipToContent", "Skip to main content")}</a>
        <header className="border-b border-border bg-background/95">
          <div className="max-w-7xl mx-auto flex h-16 items-center justify-between px-4">
            <Link href="/" className="flex items-center gap-2">
              <img src="/images/logo-icon-192.png" alt="QuillHive" className="w-8 h-8 rounded-lg" />
              <span className="text-lg font-bold"><span className="text-foreground">Quill</span><span className="text-primary">Hive</span></span>
            </Link>
            <div className="flex items-center gap-3 text-sm">
              {user ? <Link href="/" className="rounded-lg bg-primary px-3 py-2 font-medium text-primary-foreground">{t("nav.goToQuillHive", "Go to QuillHive")}</Link> : <>
                <Link href="/login" className="text-muted-foreground hover:text-foreground">{t("auth.signIn", "Sign in")}</Link>
                <Link href="/signup" className="rounded-lg bg-primary px-3 py-2 font-medium text-primary-foreground">{t("nav.joinFree", "Join free")}</Link>
              </>}
            </div>
          </div>
        </header>
        <main id="main-content" tabIndex={-1}>{children}</main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <a href="#main-content" className="skip-to-content">{t("common.skipToContent", "Skip to main content")}</a>
      <RouteProgress />
      {/* ── TOP HEADER ── */}
      <header className="fixed top-0 inset-x-0 z-40 h-16 bg-background/90 backdrop-blur-lg border-b border-border">
        <div className="h-full flex items-center gap-3 px-4">
          {/* Logo */}
          <Link href="/" className="flex items-center gap-2 group shrink-0">
            <img src="/images/logo-icon-192.png" alt="QuillHive" className="w-8 h-8 rounded-lg group-hover:scale-105 transition-transform" />
            <span className="font-bold text-lg tracking-tight hidden sm:block"><span className="text-foreground">Quill</span><span className="text-primary">Hive</span></span>
          </Link>

          {/* Search - fills centre */}
          <GlobalSearch />

          {/* Right: Language + Notifications bell immediately beside
              Messages (all widths) + Avatar. Notifications live here
              only — not dropdown, not bottom nav, not sidebar. */}
          <div className="flex items-center gap-1 shrink-0">
            <LanguageSwitcher saveToBackend={!!user} />
            {user && (
              <Link
                href="/notifications"
                className="relative flex h-10 w-10 items-center justify-center text-muted-foreground hover:text-foreground rounded-full hover:bg-muted transition-colors"
                aria-label={unreadNotifCount > 0
                  ? t("nav.unreadAlerts", "{{count}} unread alerts", { count: unreadNotifCount })
                  : t("nav.notifications", "Notifications")}
                title={t("nav.notifications", "Notifications")}
              >
                <Bell className="w-5 h-5" />
                {unreadNotifCount > 0 && (
                  <span className="absolute top-0.5 end-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">
                    {unreadNotifCount > 9 ? "9+" : unreadNotifCount}
                  </span>
                )}
              </Link>
            )}
            <Link
              href="/messages"
              onClick={() => { setLiveMessageCount(0); setBaseMessageCount(0); }}
              className="relative flex h-10 w-10 items-center justify-center text-muted-foreground hover:text-foreground rounded-full hover:bg-muted transition-colors"
              aria-label={t("nav.messages", "Messages")}
              title={t("nav.messages", "Messages")}
            >
              <MessageCircle className="w-5 h-5" />
              {unreadMessageCount > 0 && (
                <span className="absolute top-0.5 end-0.5 w-4 h-4 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center">
                  {unreadMessageCount > 9 ? "9+" : unreadMessageCount}
                </span>
              )}
            </Link>

            {user && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" aria-label={t("nav.accountMenu", "Account menu")} className="outline-none ring-offset-background focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded-full ms-1">
                    <Avatar className="h-8 w-8 border-2 border-transparent hover:border-primary transition-colors">
                      {avatarUrl ? <AvatarImage src={avatarUrl} alt={user.displayName} /> : null}
                      <AvatarFallback className="bg-primary/10 text-primary font-semibold text-xs">
                        {getInitials(user.displayName || user.username || "?")}
                      </AvatarFallback>
                    </Avatar>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60 rounded-xl">
                  <div className="px-3 py-3">
                    <p className="font-semibold truncate text-sm">{user.displayName || user.username}</p>
                    <p className="text-xs text-muted-foreground">@{user.username}</p>
                    {trustInfo && (
                      <span className="mt-1 flex flex-wrap items-center gap-1.5">
                        <Link href="/trust" aria-label={t("nav.trustScore", "Trust Score")} className={`inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                          ["established", "featured", "luminary"].includes(trustInfo.creatorLevel ?? "")
                            ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                            : "bg-primary/10 text-primary"
                        }`}>
                          <ShieldCheck className="w-2.5 h-2.5" />
                          {/* Creator level, never the internal tier: a brand-new
                              account reads "New Voice", not "Restricted". */}
                          {trustLevelLabel(t, trustInfo.creatorLevel) || t("nav.creatorMember", "Creator Member")}
                          {typeof trustInfo.uti === "number" && <span className="tabular-nums">{Math.round(trustInfo.uti)}</span>}
                        </Link>
                        <AiBadge isAi={trustInfo.isAi} />
                      </span>
                    )}
                  </div>
                  <DropdownMenuSeparator />

                  <DropdownMenuItem asChild>
                    <Link href={`/profile/${user.username}`} className="cursor-pointer w-full flex items-center gap-2">
                      <UserIcon className="w-4 h-4 shrink-0" />
                      <span className="min-w-0">
                        <span className="block">{t("nav.myProfile", "My Profile")}</span>
                        <span className="block text-[11px] text-muted-foreground">{t("nav.myProfileDesc", "View your profile as others see it")}</span>
                      </span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/trust" className="cursor-pointer w-full flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4" /> {t("nav.trustScore", "Trust Score")}
                    </Link>
                  </DropdownMenuItem>
                  {profileCvEnabled && (
                    profileCvPremiumOnly && !(user as any)?.isPremium ? (
                      <DropdownMenuItem asChild>
                        <Link href="/pricing" className="cursor-pointer w-full flex items-center gap-2">
                          <FileText className="w-4 h-4 shrink-0" />
                          <span className="min-w-0">
                            <span className="block">{t("nav.cvBuilder", "CV Builder")}</span>
                            <span className="block text-[11px] text-muted-foreground">{t("nav.cvPremiumOnly", "Premium members only — see plans")}</span>
                          </span>
                        </Link>
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem asChild>
                        <Link href="/cv" className="cursor-pointer w-full flex items-center gap-2">
                          <FileText className="w-4 h-4" /> {t("nav.cvBuilder", "CV Builder")}
                          {profileCvPremiumOnly && <span className="ms-auto text-[10px] font-semibold text-amber-600 dark:text-amber-400">{t("nav.premium", "Premium")}</span>}
                        </Link>
                      </DropdownMenuItem>
                    )
                  )}
                  {creatorIncomeEnabled && (
                    <DropdownMenuItem asChild>
                      <Link href="/income" className="cursor-pointer w-full flex items-center gap-2">
                        <Wallet className="w-4 h-4" /> {t("nav.income", "Income")}
                      </Link>
                    </DropdownMenuItem>
                  )}
                  {/* Explore/Trending have no mobile bottom-nav
                      slot; header search + account menu keep them
                      reachable on phones. Groups is in the bottom
                      nav, so no duplicate entry here. */}
                  <DropdownMenuItem asChild className="md:hidden">
                    <Link href="/explore" className="cursor-pointer w-full flex items-center gap-2">
                      <Compass className="w-4 h-4" /> {t("nav.explore", "Explore")}
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild className="md:hidden">
                    <Link href="/trending" className="cursor-pointer w-full flex items-center gap-2">
                      <TrendingUp className="w-4 h-4" /> {t("nav.trending", "Trending")}
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/drafts" className="cursor-pointer w-full flex items-center gap-2">
                      <FileText className="w-4 h-4" /> {t("nav.drafts", "Drafts")}
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/dashboard" className="cursor-pointer w-full flex items-center gap-2">
                      <BarChart3 className="w-4 h-4" /> {t("nav.growthDashboard", "Growth Dashboard")}
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild className="md:hidden">
                    <Link href="/library" className="cursor-pointer w-full flex items-center gap-2">
                      <BookOpen className="w-4 h-4" /> {t("nav.library", "Library")}
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild className="md:hidden">
                    <Link href="/saved" className="cursor-pointer w-full flex items-center gap-2">
                      <Bookmark className="w-4 h-4" /> {t("nav.savedPosts", "Saved Posts")}
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild className="md:hidden">
                    <Link href="/archive" className="cursor-pointer w-full flex items-center gap-2">
                      <Archive className="w-4 h-4" /> {t("nav.yourArchive", "Your Archive")}
                    </Link>
                  </DropdownMenuItem>
                  {canAccessStudio && (
                    <DropdownMenuItem asChild className="md:hidden">
                      <Link href="/motion" className="cursor-pointer w-full flex items-center gap-2">
                        <Film className="w-4 h-4" /> {t("nav.studio", "Studio")}
                      </Link>
                    </DropdownMenuItem>
                  )}
                  {chainsEnabled && (
                    <DropdownMenuItem asChild>
                      <Link href="/chains" className="cursor-pointer w-full flex items-center gap-2">
                        <Link2 className="w-4 h-4" /> {t("nav.chains", "Chains")}
                      </Link>
                    </DropdownMenuItem>
                  )}
                  {boostEnabled && (
                  <DropdownMenuItem asChild>
                    <Link href="/promotions" className="cursor-pointer w-full flex items-center gap-2">
                      <Sparkles className="w-4 h-4" /> {t("nav.promotions", "Promotions")}
                    </Link>
                  </DropdownMenuItem>
                  )}
                  {adsEnabled && (
                    <DropdownMenuItem asChild>
                      <Link href="/ads" className="cursor-pointer w-full flex items-center gap-2">
                        <Megaphone className="w-4 h-4" /> {t("nav.createAd", "Create Ad")}
                      </Link>
                    </DropdownMenuItem>
                  )}
                  {referralProgramEnabled && (
                    <DropdownMenuItem asChild>
                      <Link href="/invite" className="cursor-pointer w-full flex items-center gap-2">
                        <Users className="w-4 h-4" /> {t("nav.inviteCreators", "Invite Creators")}
                      </Link>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem asChild>
                    <Link href="/support" className="cursor-pointer w-full flex items-center gap-2">
                      <LifeBuoy className="w-4 h-4" /> {t("nav.supportComplaints", "Support & complaints")}
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/settings" className="cursor-pointer w-full flex items-center gap-2">
                      <Settings className="w-4 h-4" /> {t("nav.settings", "Settings")}
                    </Link>
                  </DropdownMenuItem>
                  {(user as any)?.role && ["moderator", "admin", "super_admin"].includes((user as any).role) && (
                    <DropdownMenuItem asChild>
                      <Link href="/admin" className="cursor-pointer w-full flex items-center gap-2 text-violet-600 dark:text-violet-400">
                        <ShieldCheck className="w-4 h-4" /> {t("nav.adminPanel", "Admin Panel")}
                      </Link>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={toggleTheme} className="cursor-pointer flex items-center gap-2">
                    {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                    {theme === "dark" ? t("nav.lightMode", "Light mode") : t("nav.darkMode", "Dark mode")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={logout} className="text-destructive focus:bg-destructive/10 cursor-pointer flex items-center gap-2">
                    <LogOut className="w-4 h-4" /> {t("nav.signOut", "Sign Out")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      </header>

      {/* ── LAYOUT BODY ── */}
      <div className="flex pt-16">
        {/* Desktop Left Sidebar */}
        <aside className="hidden md:flex flex-col fixed top-16 start-0 w-56 h-[calc(100vh-4rem)] border-e border-border bg-background z-30 overflow-y-auto">
          <nav className="flex flex-col gap-1 p-3 flex-1">
            {NAV_ITEMS.map(item => (
              <SidebarNavItem key={item.href} item={item} />
            ))}
          </nav>
          <div className="p-3 border-t border-border">
            <Button variant="ghost" size="sm" onClick={toggleTheme} className="w-full justify-start gap-2 text-muted-foreground text-sm rounded-lg">
              {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              {theme === "dark" ? t("nav.lightMode", "Light mode") : t("nav.darkMode", "Dark mode")}
            </Button>
          </div>
        </aside>

        {/* Main Content */}
        <main id="main-content" tabIndex={-1} className="flex-1 md:ms-56 pb-20 md:pb-6 min-h-[calc(100vh-4rem)] w-full max-w-full">
          {user && <StrikesBanner />}
          <PageContainer>
            {children}
          </PageContainer>
        </main>
      </div>

      {/* ── MOBILE BOTTOM NAV ── */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-background/95 backdrop-blur-xl border-t border-border pb-safe">
        <div className="flex items-center px-0.5 py-1">
          {MOBILE_PRIMARY.map(item => {
            const Icon = item.icon;
            const isCreate = item.href === "__create__";
            const active = isActive(item.href, item.href === "/");

            return (
              <button
                type="button"
                aria-label={t(item.labelKey, item.label)}
                aria-current={active ? "page" : undefined}
                key={item.href}
                onClick={() => {
                  if (isCreate) { setCreateOpen(true); return; }
                  handleNavClick(item.href);
                  navigate(item.href);
                }}
                className="flex min-h-12 min-w-0 flex-1 flex-col items-center justify-center px-0.5 py-1"
              >
                <div className={`relative flex items-center justify-center rounded-xl transition-all duration-200 ${
                  isCreate
                    ? "w-10 h-10 bg-primary text-primary-foreground shadow-md shadow-primary/30 -translate-y-1 rounded-xl"
                    : active ? "p-2 bg-primary/10 text-primary" : "p-2 text-muted-foreground"
                }`}>
                  <Icon className="w-5 h-5" />
                </div>
                <span className={`max-w-full truncate text-[10px] leading-tight mt-0.5 font-medium ${active || isCreate ? "text-primary" : "text-muted-foreground"}`}>
                  {t(item.labelKey, item.label)}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Create Type Selector */}
      <CreateTypeSelector open={createOpen} onClose={() => setCreateOpen(false)} />
    </div>
  );
}
