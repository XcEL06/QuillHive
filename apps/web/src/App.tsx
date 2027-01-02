import { useEffect, lazy, Suspense } from "react";
import { TOKEN_KEY, SESSION_HINT_KEY, getStoredToken, hasStoredSession } from "@/lib/api";
import { authGuardAction, loginPathFor, postLoginPath } from "@/lib/auth-redirect";
import { Switch, Route, Router as WouterRouter, useLocation, useSearch, Redirect, Link } from "wouter";
import { recordNavigation } from "@/lib/navigationHistory";
import { useFeature, useFeatureFlagState } from "@/lib/features";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuthStore } from "@/store/auth";
import { useT, useI18n } from "@/lib/i18n";
import { useTextSize } from "@/hooks/use-text-size";
import NotFound from "@/pages/not-found";
import Auth from "@/pages/auth/Auth";
import VerifyEmailPage from "@/pages/auth/VerifyEmailPage";
import ConfirmEmailChangePage from "@/pages/auth/ConfirmEmailChangePage";
import ForgotPasswordPage from "@/pages/auth/ForgotPasswordPage";
import ResetPasswordPage from "@/pages/auth/ResetPasswordPage";
import { CookieConsent } from './components/CookieConsent';
import { PwaInstallBanner } from './components/PwaInstallBanner';
import { NotificationToast } from './components/NotificationToast';
import { ErrorBoundary } from "@/components/ErrorBoundary";

const Home = lazy(() => import("@/pages/home/Home"));
const Network = lazy(() => import("@/pages/network/Network"));
const Explore = lazy(() => import("@/pages/explore/Explore"));
const Write = lazy(() => import("@/pages/write/Write"));
const Profile = lazy(() => import("@/pages/profile/Profile"));
const CvBuilder = lazy(() => import("@/pages/cv/CvBuilder"));
const PostDetail = lazy(() => import("@/pages/post/PostDetail"));
const Messages = lazy(() => import("@/pages/messages/Messages"));
const Groups = lazy(() => import("@/pages/groups/Groups"));
const Workspace = lazy(() => import("@/pages/workspace/Workspace"));
const OpportunityDetail = lazy(() => import("@/pages/workspace/OpportunityDetail"));
const Notifications = lazy(() => import("@/pages/notifications/Notifications"));
const Settings = lazy(() => import("@/pages/settings/Settings"));
const Gallery = lazy(() => import("@/pages/gallery/Gallery"));
const Search = lazy(() => import("@/pages/search/Search"));
const Admin = lazy(() => import("@/pages/admin/Admin"));
const CreatorDashboard = lazy(() => import("@/pages/dashboard/CreatorDashboard"));
const ProfileViewers = lazy(() => import("@/pages/profile/ProfileViewers"));
const Saved = lazy(() => import("@/pages/saved/Saved"));
const Archive = lazy(() => import("@/pages/archive/Archive"));
const UploadCenter = lazy(() => import("@/pages/upload/UploadCenter"));
const SupportHub = lazy(() => import("@/pages/support/SupportHub"));
const Terms = lazy(() => import("./pages/legal/Terms").then(m => ({ default: m.Terms })));
const Privacy = lazy(() => import("./pages/legal/Privacy").then(m => ({ default: m.Privacy })));
const Safety = lazy(() => import("./pages/legal/Safety").then(m => ({ default: m.Safety })));
const ContentPolicy = lazy(() => import("./pages/legal/ContentPolicy").then(m => ({ default: m.ContentPolicy })));
const About = lazy(() => import("./pages/legal/About").then(m => ({ default: m.About })));
const Contact = lazy(() => import("./pages/legal/Contact").then(m => ({ default: m.Contact })));
const CommunityGuidelines = lazy(() => import("./pages/legal/CommunityGuidelines").then(m => ({ default: m.CommunityGuidelines })));
const CopyrightPolicy = lazy(() => import("./pages/legal/CopyrightPolicy").then(m => ({ default: m.CopyrightPolicy })));
const Onboarding = lazy(() => import("@/pages/onboarding/Onboarding"));
const TopicFeed = lazy(() => import("@/pages/topics/TopicFeed"));
const Series = lazy(() => import("@/pages/series/Series"));
const IncomePage = lazy(() => import("@/pages/income/IncomePage"));
const PromotionsPage = lazy(() => import("@/pages/promotions/PromotionsPage"));
const CreateAdPage = lazy(() => import("@/pages/ads/CreateAd"));
const Portfolio = lazy(() => import("@/pages/portfolio/Portfolio"));
const Motion = lazy(() => import("@/pages/motion/Motion"));
const Pricing = lazy(() => import("@/pages/pricing/Pricing"));
const Drafts = lazy(() => import("@/pages/drafts/Drafts"));
const Library = lazy(() => import("@/pages/library/Library"));
const LibraryEntry = lazy(() => import("@/pages/library/LibraryEntry"));
const AddToLibrary = lazy(() => import("@/pages/library/AddToLibrary"));
const PollNew = lazy(() => import("@/pages/polls/PollNew"));
const SparksNew = lazy(() => import("@/pages/sparks/SparksNew"));
const SparksArchive = lazy(() => import("@/pages/sparks/SparksArchive"));
const MotionUpload = lazy(() => import("@/pages/motion/MotionUpload"));
const ChainDiscover = lazy(() => import("@/pages/chains/ChainDiscover"));
const ChainNew = lazy(() => import("@/pages/chains/ChainNew"));
const ChainView = lazy(() => import("@/pages/chains/ChainView"));
const ChainMine = lazy(() => import("@/pages/chains/ChainMine"));
const ChainAnalytics = lazy(() => import("@/pages/chains/ChainAnalytics"));
const CarouselGenerator = lazy(() => import("@/pages/carousel/CarouselGenerator"));
const PaymentComplete = lazy(() => import("@/pages/payments/PaymentComplete"));
const Highlights = lazy(() => import("@/pages/highlights/Highlights"));
const TrustScore = lazy(() => import("@/pages/trust/TrustScore"));

const PUBLIC_ROUTES = [
  "/about",
  "/contact",
  "/content-policy",
  "/copyright",
  "/community-guidelines",
  "/forgot-password",
  "/library",
  "/post",
  "/pricing",
  "/privacy",
  "/register",
  "/reset-password",
  "/signup",
  "/terms",
  "/safety",
  "/verify-email",
  "/settings/confirm-email",
  "/auth/oauth-complete",
  "/explore",
  "/trending",
  "/series",
  "/gallery",
  "/u",
];

function isPublicRoute(location: string) {
  const pathname = location.split("?", 1)[0].replace(/\/$/, "") || "/";
  return /^\/groups\/\d+$/.test(pathname)
    || /^\/profile\/[^/]+$/.test(pathname)
    || PUBLIC_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

function PageLoader() {
  return (
    <div className="max-w-2xl mx-auto px-4 py-8 space-y-4 animate-pulse">
      <div className="flex items-center gap-3 mb-6">
        <div className="h-9 w-9 rounded-full bg-muted" />
        <div className="space-y-1.5">
          <div className="h-3 w-28 rounded bg-muted" />
          <div className="h-2.5 w-20 rounded bg-muted" />
        </div>
      </div>
      <div className="h-40 rounded-2xl bg-muted" />
      <div className="h-4 w-full rounded bg-muted" />
      <div className="h-4 w-4/5 rounded bg-muted" />
      <div className="h-4 w-3/5 rounded bg-muted" />
      <div className="mt-6 h-40 rounded-2xl bg-muted" />
      <div className="h-4 w-full rounded bg-muted" />
      <div className="h-4 w-2/3 rounded bg-muted" />
    </div>
  );
}

function AppRoot({ children }: { children: React.ReactNode }) {
  const { refreshUser } = useAuthStore();

  useEffect(() => {
    // refreshUser is single-flight and owns isInitializing/status, so
    // StrictMode double-effects share one bootstrap instead of racing.
    void refreshUser();
  }, [refreshUser]);

  useEffect(() => {
    // Multi-tab: another tab signing in/out (or rotating tokens) updates
    // localStorage; reflect that here instead of acting on stale state.
    const onStorage = (event: StorageEvent) => {
      if (event.key !== TOKEN_KEY && event.key !== SESSION_HINT_KEY) return;
      const state = useAuthStore.getState();
      if (!getStoredToken() && !hasStoredSession()) {
        if (state.status === "authenticated" || state.status === "unavailable") state.logout();
      } else if (state.status !== "unknown") {
        // Rotation or a different account signing in over there: revalidate
        // so this tab's user always matches the stored token.
        void state.refreshUser();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  return <>{children}</>;
}

function AuthUnavailable() {
  const t = useT();
  const { refreshUser } = useAuthStore();
  return (
    <div className="min-h-[50vh] flex items-center justify-center px-6">
      <div className="max-w-md text-center space-y-3">
        <h1 className="text-xl font-bold text-foreground">
          {t("auth.sessionCheckUnavailableTitle", "We couldn't verify your session")}
        </h1>
        <p className="text-muted-foreground">
          {t("auth.sessionCheckUnavailableBody", "You are still signed in, but the server didn't respond. Check your connection and try again.")}
        </p>
        <button
          type="button"
          onClick={() => void refreshUser()}
          className="inline-block pt-2 text-sm text-primary hover:underline"
        >
          {t("auth.sessionCheckRetry", "Try again")}
        </button>
      </div>
    </div>
  );
}

function AuthGuard({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, status } = useAuthStore();
  const [location, setLocation] = useLocation();

  useEffect(() => {
    // Never redirect while bootstrap is unresolved ("unknown") or failed
    // transiently ("unavailable"): on refresh isAuthenticated starts false,
    // and this effect runs before AppRoot's bootstrap effect, so redirecting
    // here bounced signed-in users to /login on every page refresh.
    if (authGuardAction(status) !== "login") return;
    if (location !== "/" && location !== "/login" && location !== "/explore" && !isPublicRoute(location)) {
      setLocation(loginPathFor(`${window.location.pathname}${window.location.search}`), { replace: true });
    }
  }, [status, location, setLocation]);

  // Sync the account language preference after login / on a new device:
  // the backend value wins over localStorage/browser detection.
  const userLang = useAuthStore(
    (state) => ((state.user as any)?.lang || (state.user as any)?.languagePreference) as string | undefined,
  );
  // Sync the account text-size preference after login / on a new
  // device (localStorage already applied this device's copy pre-paint;
  // reconcile adopts a size chosen elsewhere or re-saves an unsynced
  // local choice). See lib/textSizePref.
  const accountTextSize = useAuthStore((state) => state.user?.textSize);
  const accountUserId = useAuthStore((state) => state.user?.id);
  useEffect(() => {
    if (isAuthenticated && accountUserId != null) {
      useTextSize.getState().reconcileTextSize(accountTextSize, accountUserId);
    }
  }, [isAuthenticated, accountTextSize, accountUserId]);

  useEffect(() => {
    if (isAuthenticated && userLang && userLang !== useI18n.getState().lang) {
      useI18n.getState().setLang(userLang).catch((error) => {
        console.error('[i18n] Failed to apply saved language', error);
      });
    }
  }, [isAuthenticated, userLang]);

  useEffect(() => {
    const u = useAuthStore.getState().user as any;
    if (isAuthenticated && u && u.onboardingComplete === false) {
      if (location !== "/onboarding") {
        setLocation("/onboarding", { replace: true });
      }
    }
  }, [isAuthenticated, location, setLocation]);

  const action = authGuardAction(status);
  if (action === "wait") return null;
  if (action === "unavailable" && !isPublicRoute(location)) {
    return <AuthUnavailable />;
  }
  return <>{children}</>;
}

function GuestGuard({ children }: { children: React.ReactNode }) {
  const { status } = useAuthStore();
  const [, setLocation] = useLocation();

  useEffect(() => {
    if (status === "authenticated") setLocation(postLoginPath(window.location.search), { replace: true });
  }, [status, setLocation]);

  // Wait for bootstrap instead of flashing the login form at a signed-in
  // user who just refreshed; "unavailable" still shows the form so signing
  // in again remains possible.
  if (status === "unknown" || status === "authenticated") return null;
  return <>{children}</>;
}

const ADMIN_ALLOWED_ROLES = ["moderator", "admin", "super_admin"];

function AdminGuard({ children }: { children: React.ReactNode }) {
  const { user, status } = useAuthStore();
  const [, setLocation] = useLocation();

  useEffect(() => {
    const action = authGuardAction(status);
    if (action === "wait" || action === "unavailable") return;
    if (action === "login") {
      setLocation(loginPathFor(`${window.location.pathname}${window.location.search}`), { replace: true });
      return;
    }
    const role = (user as any)?.role;
    if (!ADMIN_ALLOWED_ROLES.includes(role)) { setLocation("/", { replace: true }); }
  }, [status, user, setLocation]);

  const action = authGuardAction(status);
  if (action === "wait") return null;
  if (action === "unavailable") return <AuthUnavailable />;
  const role = (user as any)?.role;
  if (action !== "allow" || !ADMIN_ALLOWED_ROLES.includes(role)) return null;
  return <>{children}</>;
}

// Lazy so the app shell stays out of the entry chunk; only needed when
// a signed-in user lands on a switched-off feature (e.g. /promotions
// with boost off), that must stay inside their account, not a bare page.
const LazyAppLayout = lazy(() =>
  import("@/components/layout/AppLayout").then((m) => ({ default: m.AppLayout })),
);

export function FeatureUnavailable({ title }: { title?: string }) {
  const t = useT();
  const { user } = useAuthStore();
  const body = (
    <div className="mx-auto flex min-h-[50vh] max-w-md flex-col items-center justify-center px-6 text-center">
      <h1 className="text-xl font-bold text-foreground">
        {title ?? t("feature.unavailableTitle", "This feature is currently unavailable")}
      </h1>
      <p className="mt-2 text-muted-foreground">
        {t("feature.unavailableBody", "It has been turned off by the site administrators. Please check back later.")}
      </p>
      {/* Anchor + pushState (not wouter Link): this component is also
          rendered bare in tests/outside the Router; in-app it still
          navigates client-side without a full-page reload. */}
      <a
        href="/explore"
        onClick={(e) => {
          e.preventDefault();
          window.history.pushState(null, "", "/explore");
          window.dispatchEvent(new PopStateEvent("popstate"));
        }}
        className="mt-4 text-sm font-medium text-primary hover:underline"
      >
        {t("feature.unavailableAction", "Explore QuillHive instead")}
      </a>
    </div>
  );
  return user ? <LazyAppLayout>{body}</LazyAppLayout> : body;
}

function FeatureRoute({
  flag,
  title,
  children,
}: {
  flag: string;
  title?: string;
  children: React.ReactNode;
}) {
  const { enabled, loaded } = useFeatureFlagState(flag);
  if (!loaded) return <PageLoader />;
  if (!enabled) return <FeatureUnavailable title={title} />;
  return <>{children}</>;
}

function StudioRoute({ children }: { children: React.ReactNode }) {
  const { user, status } = useAuthStore();
  const { enabled, loaded: flagsLoaded } = useFeatureFlagState("motion_enabled");
  const role = (user as any)?.role;

  if (status === "unknown" || !flagsLoaded) return null;
  if (status === "unavailable") return <AuthUnavailable />;
  if (!enabled || !["admin", "super_admin"].includes(role ?? "")) {
    return <FeatureUnavailable />;
  }

  return <>{children}</>;
}

function MaintenanceNotice() {
  const t = useT();
  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-6">
      <div className="max-w-md text-center space-y-3">
        <h1 className="text-2xl font-bold text-foreground">{t("maintenance.title", "QuillHive is temporarily unavailable")}</h1>
        <p className="text-muted-foreground">
          {t("maintenance.body", "We’re making a few improvements. Please check back shortly.")}
        </p>
        <Link href="/login" className="inline-block pt-4 text-sm text-primary hover:underline">
          {t("maintenance.adminSignIn", "Site admin? Sign in →")}
        </Link>
      </div>
    </div>
  );
}

function Router() {
  const { user, status } = useAuthStore();

  return (
    <Switch>
      <Route path="/login"><GuestGuard><Auth /></GuestGuard></Route>
      <Route path="/signup"><GuestGuard><Auth /></GuestGuard></Route>
      <Route path="/register"><Redirect replace to={`/signup${window.location.search}`} /></Route>
      <Route path="/join/:code">{params => <Redirect replace to={`/signup?invite=${encodeURIComponent(params.code)}`} />}</Route>
      <Route path="/auth/magic" component={Auth} />
      <Route path="/auth/oauth-complete" component={Auth} />
      <Route path="/verify-email" component={VerifyEmailPage} />
      <Route path="/settings/confirm-email" component={ConfirmEmailChangePage} />
      <Route path="/forgot-password" component={ForgotPasswordPage} />
      <Route path="/reset-password" component={ResetPasswordPage} />

      <Route path="/">
        <AuthGuard><Home /></AuthGuard>
      </Route>
      <Route path="/explore">
        <AuthGuard><Explore /></AuthGuard>
      </Route>
      <Route path="/network">
        <AuthGuard><Network /></AuthGuard>
      </Route>
      <Route path="/polls/new">
        <AuthGuard><FeatureRoute flag="post_creation_enabled"><FeatureRoute flag="polls_enabled"><PollNew /></FeatureRoute></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/chains/new">
        <AuthGuard><FeatureRoute flag="chains_enabled"><ChainNew /></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/chains/mine">
        <AuthGuard><FeatureRoute flag="chains_enabled"><ChainMine /></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/chains/:id/analytics">
        <AuthGuard><FeatureRoute flag="chains_enabled"><ChainAnalytics /></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/chains/:id">
        <AuthGuard><FeatureRoute flag="chains_enabled"><ChainView /></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/chains">
        <AuthGuard><FeatureRoute flag="chains_enabled"><ChainDiscover /></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/write">
        <AuthGuard><FeatureRoute flag="post_creation_enabled"><Write /></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/profile/:username">
        <AuthGuard><Profile /></AuthGuard>
      </Route>
      <Route path="/post/:id">
        <PostDetail />
      </Route>
      <Route path="/messages">
        <AuthGuard><Messages /></AuthGuard>
      </Route>
      <Route path="/messages/:convId">
        <AuthGuard><Messages /></AuthGuard>
      </Route>
      <Route path="/groups/:id">
        <Groups />
      </Route>
      <Route path="/g/:slug/members">
        <AuthGuard><Groups /></AuthGuard>
      </Route>
      <Route path="/g/:slug">
        <AuthGuard><Groups /></AuthGuard>
      </Route>
      <Route path="/workspace">
        <AuthGuard><Workspace /></AuthGuard>
      </Route>
      <Route path="/groups">
        <AuthGuard><Groups /></AuthGuard>
      </Route>

      <Route path="/profile">
        <AuthGuard><Profile /></AuthGuard>
      </Route>
      <Route path="/cv">
        <AuthGuard><CvBuilder /></AuthGuard>
      </Route>
      {/* Jobs/Opportunities/Talent standalone surfaces removed: Workspace only */}
      <Route path="/jobs/post"><Redirect replace to="/workspace?tab=work" /></Route>
      <Route path="/jobs/:id"><AuthGuard><OpportunityDetail /></AuthGuard></Route>
      <Route path="/jobs"><Redirect replace to="/workspace?tab=work" /></Route>
      <Route path="/talent-scout"><Redirect replace to="/workspace?tab=talent" /></Route>
      <Route path="/talent/:id"><Redirect replace to="/workspace?tab=talent" /></Route>
      <Route path="/talent"><Redirect replace to="/workspace?tab=talent" /></Route>
      {/* Studio is admin-only while motion is in testing: StudioRoute
          requires motion_enabled AND an admin/super_admin role, matching
          the nav entry. A plain FeatureRoute let any signed-in user in
          by direct URL once the flag flipped on. */}
      <Route path="/motion/upload">
        <AuthGuard><FeatureRoute flag="post_creation_enabled"><StudioRoute><MotionUpload /></StudioRoute></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/motion">
        <AuthGuard><StudioRoute><Motion /></StudioRoute></AuthGuard>
      </Route>
      <Route path="/notifications">
        <AuthGuard><Notifications /></AuthGuard>
      </Route>
      <Route path="/settings">
        <AuthGuard><Settings /></AuthGuard>
      </Route>
      <Route path="/trust/me"><Redirect replace to="/trust" /></Route>
      <Route path="/trust">
        <AuthGuard><TrustScore /></AuthGuard>
      </Route>
      <Route path="/dashboard">
        <AuthGuard><CreatorDashboard /></AuthGuard>
      </Route>
      <Route path="/profile-viewers">
        <AuthGuard><ProfileViewers /></AuthGuard>
      </Route>
      <Route path="/saved">
        <AuthGuard><Saved /></AuthGuard>
      </Route>
      <Route path="/archive">
        <AuthGuard><Archive /></AuthGuard>
      </Route>
      <Route path="/drafts">
        <AuthGuard><Drafts /></AuthGuard>
      </Route>
      {/* Trending is part of the Home feed algorithm now, not a page. */}
      <Route path="/trending"><Redirect replace to="/" /></Route>
      <Route path="/sparks/archive">
        <AuthGuard><FeatureRoute flag="quick_posts_enabled"><SparksArchive /></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/sparks/new">
        <AuthGuard><FeatureRoute flag="post_creation_enabled"><FeatureRoute flag="quick_posts_enabled"><SparksNew /></FeatureRoute></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/challenges/:id"><Redirect replace to="/explore" /></Route>
      <Route path="/challenges"><Redirect replace to="/explore" /></Route>
      <Route path="/highlights"><AuthGuard><FeatureRoute flag="highlights_enabled"><Highlights /></FeatureRoute></AuthGuard></Route>
      <Route path="/inbox">
        <Redirect replace to="/workspace?tab=collaborate" />
      </Route>
      <Route path="/upload">
        <AuthGuard><UploadCenter /></AuthGuard>
      </Route>
      <Route path="/support">
        <AuthGuard><SupportHub /></AuthGuard>
      </Route>
      <Route path="/gallery">
        <AuthGuard><FeatureRoute flag="gallery_enabled"><Gallery /></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/search">
        <AuthGuard><Search /></AuthGuard>
      </Route>
      <Route path="/onboarding">
        <AuthGuard><Onboarding /></AuthGuard>
      </Route>
      <Route path="/topics/:slug">
        <AuthGuard><TopicFeed /></AuthGuard>
      </Route>
      <Route path="/collections/:id"><Redirect replace to="/library" /></Route>
      <Route path="/collections"><Redirect replace to="/library" /></Route>
      <Route path="/series/:id">
        <AuthGuard><FeatureRoute flag="series_enabled"><Series /></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/series">
        <AuthGuard><FeatureRoute flag="series_enabled"><Series /></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/income">
        <AuthGuard><FeatureRoute flag="creator_income_enabled"><IncomePage /></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/payments/complete">
        <AuthGuard><PaymentComplete /></AuthGuard>
      </Route>
      <Route path="/analytics">
        <Redirect replace to="/promotions" />
      </Route>
      <Route path="/promotions">
        <AuthGuard><FeatureRoute flag="boost_enabled"><PromotionsPage /></FeatureRoute></AuthGuard>
      </Route>
      <Route path="/ads">
        <AuthGuard><CreateAdPage /></AuthGuard>
      </Route>
      <Route path="/ads/new"><Redirect replace to="/ads" /></Route>
      <Route path="/carousel">
        {status === "unknown"
          ? null
          : status === "unavailable"
            ? <AuthUnavailable />
            : user?.role === 'admin' || user?.role === 'super_admin'
              ? <Suspense fallback={<PageLoader />}><CarouselGenerator /></Suspense>
              : <FeatureUnavailable />
        }
      </Route>
      {/* Invites live in Settings; /invite is only a redirect. */}
      <Route path="/invite"><Redirect replace to="/settings#invites" /></Route>

      <Route path="/opportunities/search"><Redirect replace to="/workspace?tab=talent" /></Route>
      <Route path="/opportunities/:id"><AuthGuard><OpportunityDetail /></AuthGuard></Route>
      <Route path="/opportunities"><Redirect replace to="/workspace?tab=work" /></Route>

      <Route path="/portfolio/:username"><Portfolio /></Route>
      <Route path="/portfolio"><Portfolio /></Route>

      {/* Library - public, no auth required */}
      <Route path="/library" component={Library} />
      <Route path="/library/new" component={AddToLibrary} />
      <Route path="/library/:slug" component={LibraryEntry} />

      {/* Public profile at /u/:username - SEO-friendly canonical URL */}
      <Route path="/u/:username">
        <Profile />
      </Route>

      <Route path="/admin/groups">
        <AdminGuard><Admin initialTab="groups" /></AdminGuard>
      </Route>
      <Route path="/admin">
        <AdminGuard><Admin /></AdminGuard>
      </Route>
      <Route path="/pricing"><Pricing /></Route>
      <Route path="/terms"><Terms /></Route>
      <Route path="/privacy"><Privacy /></Route>
      <Route path="/safety"><Safety /></Route>
      <Route path="/content-policy"><ContentPolicy /></Route>
      <Route path="/community-guidelines"><CommunityGuidelines /></Route>
      <Route path="/copyright"><CopyrightPolicy /></Route>
      <Route path="/about"><About /></Route>
      <Route path="/contact"><Contact /></Route>
      <Route component={NotFound} />
    </Switch>
  );
}

export default function App() {
  return (
    <TooltipProvider>
      <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
        <AppShell />
      </WouterRouter>
      <NotificationToast />
      <Toaster />
      <CookieConsent />
      <PwaInstallBanner />
    </TooltipProvider>
  );
}

function AppShell() {
  const { user } = useAuthStore();
  const [location] = useLocation();
  const search = useSearch();
  // Track in-app history so phone/browser back and BackButton return to
  // the previous page instead of Home (document.referrer is empty for
  // SPA navigation).
  useEffect(() => {
    recordNavigation(search ? `${location}?${search}` : location);
  }, [location, search]);
  const maintenanceMode = useFeature("maintenance_mode");
  const isAdminUser = user?.role === "admin" || user?.role === "super_admin";
  const blockedByMaintenance = maintenanceMode && !isAdminUser;

  return (
    <>
      {blockedByMaintenance ? <MaintenanceNotice /> : (
        <ErrorBoundary>
          <Suspense fallback={<PageLoader />}>
            <AppRoot><Router /></AppRoot>
          </Suspense>
        </ErrorBoundary>
      )}
    </>
  );
}
