import { useEffect, useState } from "react";
import { BackButton } from "@/components/ui/BackButton";
import { useLocation } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Loader2, CheckCircle2, AlertCircle, MailCheck } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { useT } from "@/lib/i18n";

/**
 * Landing page for the email-change confirmation link sent to the NEW
 * address. Confirming revokes every session, so the user signs in
 * again with the new email.
 */
export default function ConfirmEmailChangePage() {
  const t = useT();
  const [, setLocation] = useLocation();
  const { logout } = useAuthStore();
  const [status, setStatus] = useState<"loading" | "success" | "error">("loading");
  const [message, setMessage] = useState("Confirming your new email…");

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("token");
    if (!token) {
      setStatus("error");
      setMessage(t("ui.missingConfirmationTokenRequestANew", "Missing confirmation token. Request a new email change from Settings."));
      return;
    }
    (async () => {
      try {
        const res = await apiFetch("/api/auth/confirm-email-change", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "This link is invalid or expired.");
        logout();
        setStatus("success");
        setMessage(data.message || "Email changed. Sign in again with your new email.");
      } catch (e) {
        setStatus("error");
        setMessage(e instanceof Error ? e.message : "This link is invalid or expired.");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-background">
      <Card className="max-w-md w-full">
        <CardContent className="p-8 text-center space-y-4">
          <div className="text-start"><BackButton fallback="/settings" /></div>
          {status === "loading" && <Loader2 className="w-12 h-12 mx-auto text-primary animate-spin" aria-hidden />}
          {status === "success" && <CheckCircle2 className="w-12 h-12 mx-auto text-emerald-500" aria-hidden />}
          {status === "error" && <AlertCircle className="w-12 h-12 mx-auto text-destructive" aria-hidden />}
          <h1 className="text-2xl font-serif font-bold flex items-center justify-center gap-2">
            <MailCheck className="w-5 h-5" aria-hidden /> {t("ui.confirmEmailChange", "Confirm email change")}
          </h1>
          <p className="text-muted-foreground" role={status === "error" ? "alert" : undefined}>{message}</p>
          {status !== "loading" && (
            <Button onClick={() => setLocation("/login")} className="rounded-xl w-full">
              {t("ui.goToSignIn", "Go to sign in")}
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
