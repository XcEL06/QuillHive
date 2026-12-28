import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { TrustProfilePanel } from "@/components/trust/TrustProfilePanel";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiFetch, getApiErrorMessage, getStoredToken } from "@/lib/api";
import { useT } from "@/lib/i18n";

type TrustVisibilityChoice = "public" | "followers" | "mutuals" | "private";
type TrustDisplayChoice = "score_level" | "level_only" | "hidden";

/**
 * Your Trust Score page (/trust): full breakdown, progress to the next
 * level, and who can see it. This is where every Trust Score link goes —
 * never the profile. Visibility saves through the same privacy endpoint
 * Settings uses, so both surfaces always agree.
 */
export default function TrustScore() {
  const t = useT();
  const { toast } = useToast();
  const [visibility, setVisibility] = useState<TrustVisibilityChoice>("public");
  const [display, setDisplay] = useState<TrustDisplayChoice>("score_level");
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    const token = getStoredToken();
    apiFetch("/api/users/me/privacy", {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) return;
        if (["public", "followers", "mutuals", "private"].includes(data.trustScoreVisibility)) {
          setVisibility(data.trustScoreVisibility);
        }
        if (["score_level", "level_only", "hidden"].includes(data.trustScoreDisplay)) {
          setDisplay(data.trustScoreDisplay);
        }
        setLoaded(true);
      })
      .catch(() => {});
  }, []);

  const save = async (key: "trustScoreVisibility" | "trustScoreDisplay", value: string) => {
    const previous = key === "trustScoreVisibility" ? visibility : display;
    if (key === "trustScoreVisibility") setVisibility(value as TrustVisibilityChoice);
    else setDisplay(value as TrustDisplayChoice);
    setSaving(key);
    try {
      const token = getStoredToken();
      const res = await apiFetch("/api/users/me/privacy", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ [key]: value }),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, "Could not save your privacy settings."));
      const data = await res.json();
      if (["public", "followers", "mutuals", "private"].includes(data.trustScoreVisibility)) {
        setVisibility(data.trustScoreVisibility);
      }
      if (["score_level", "level_only", "hidden"].includes(data.trustScoreDisplay)) {
        setDisplay(data.trustScoreDisplay);
      }
      toast({ title: "Privacy saved", description: "Your visibility settings are up to date." });
    } catch (error) {
      if (key === "trustScoreVisibility") setVisibility(previous as TrustVisibilityChoice);
      else setDisplay(previous as TrustDisplayChoice);
      toast({
        title: error instanceof Error ? error.message : "Could not save your privacy settings.",
        variant: "destructive",
      });
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-6">
      <h1 className="flex items-center gap-2 text-xl font-semibold">
        <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
        {t("nav.trustScore", "Trust Score")}
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {t(
          "settings.trustVisibilityDesc",
          "Your Trust Score is your track record on QuillHive. Choose who can see it and how it appears. You always see your full score, and hiding it never changes your score or reach.",
        )}
      </p>

      <div className="mt-6">
        {/* Remount after a visibility change so the panel note stays true. */}
        <TrustProfilePanel key={`${visibility}:${display}`} />
      </div>

      <section
        aria-label={t("settings.trustVisibilityTitle", "Trust Score visibility")}
        className="space-y-4 rounded-2xl border border-border/60 bg-card p-5"
        data-testid="trust-visibility-settings"
      >
        <h2 className="text-sm font-semibold">
          {t("settings.trustVisibilityTitle", "Trust Score visibility")}
        </h2>
        <div>
          <Label>{t("settings.trustWhoCanSee", "Who can see it")}</Label>
          <Select
            value={visibility}
            disabled={!loaded || saving !== null}
            onValueChange={(value) => void save("trustScoreVisibility", value)}
          >
            <SelectTrigger className="mt-1.5 min-h-11 rounded-xl" data-testid="select-trust-visibility">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="public">{t("settings.trustVisibilityPublic", "Everyone — including people who are not signed in")}</SelectItem>
              <SelectItem value="followers">{t("settings.trustVisibilityFollowers", "Followers — people who follow you")}</SelectItem>
              <SelectItem value="mutuals">{t("settings.trustVisibilityMutuals", "Mutuals — people you follow each other with")}</SelectItem>
              <SelectItem value="private">{t("settings.trustVisibilityPrivate", "Only me — nobody else")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>{t("settings.trustWhatTheySee", "What they see")}</Label>
          <Select
            value={display}
            disabled={!loaded || saving !== null}
            onValueChange={(value) => void save("trustScoreDisplay", value)}
          >
            <SelectTrigger className="mt-1.5 min-h-11 rounded-xl" data-testid="select-trust-display">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="score_level">{t("settings.trustDisplayScoreLevel", "Score and level — e.g. Established Creator 62")}</SelectItem>
              <SelectItem value="level_only">{t("settings.trustDisplayLevelOnly", "Level only — e.g. Established Creator")}</SelectItem>
              <SelectItem value="hidden">{t("settings.trustDisplayHidden", "Hidden — no badge anywhere")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </section>
    </div>
  );
}
