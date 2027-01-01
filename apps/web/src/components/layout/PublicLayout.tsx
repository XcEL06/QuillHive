import { Link } from "wouter";
import { useAuthStore } from "@/store/auth";
import { QuillHiveLogo } from "@/components/QuillHiveLogo";
import { Footer } from "@/components/Footer";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { AppLayout } from "@/components/layout/AppLayout";
import { useT } from "@/lib/i18n";

/**
 * Which shell a "public" page (Pricing / Request Boost, legal pages,
 * guest landing) renders in.
 *
 * Emmanuel: tapping Request Boost took him out of his account into a
 * page showing the public footer. A signed-in user must stay inside
 * the authenticated AppLayout (app header, sidebar, bottom nav, no
 * public footer) on every page — the public shell is for guests only.
 * While the session is still resolving ("unknown") render neither
 * shell's chrome, so a signed-in refresh/deep link never flashes the
 * public header/footer before switching into the app.
 */
export function layoutForAuth(
  status: string,
  user: unknown,
): "app" | "pending" | "public" {
  if (user || status === "authenticated") return "app";
  if (status === "unknown") return "pending";
  return "public";
}

export function PublicLayout({ children }: { children: React.ReactNode }) {
  const { user, status } = useAuthStore();
  const t = useT();

  const layout = layoutForAuth(status, user);
  if (layout === "app") return <AppLayout>{children}</AppLayout>;
  if (layout === "pending") {
    return (
      <div className="min-h-screen bg-background flex flex-col">
        <main className="flex-1">{children}</main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <header className="sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur-xl">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 h-[4.5rem] flex items-center justify-between">
          <Link href="/" aria-label={t("nav.homeAria", "QuillHive home")}>
            <QuillHiveLogo size={34} />
          </Link>
          <div className="flex items-center gap-3">
            <LanguageSwitcher saveToBackend={!!user} />
            {user ? (
              <Link href="/" className="text-sm font-semibold px-4 py-2 rounded-full bg-primary text-primary-foreground hover:opacity-90 transition-opacity">
                {t("nav.goToQuillHive", "Go to QuillHive")}
              </Link>
            ) : (
              <>
                <Link href="/login" className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors px-2 py-2">
                  {t("auth.signIn", "Sign in")}
                </Link>
                <Link href="/login?mode=register" className="text-sm font-semibold px-4 py-2.5 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 transition-colors shadow-sm">
                  {t("nav.joinFree", "Join free")}
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1">
        {children}
      </main>
      <Footer />
    </div>
  );
}
