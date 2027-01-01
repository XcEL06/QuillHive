import { useState, useEffect } from "react";
import { Timestamp } from '@/lib/postTimestamp';
import { Link2, Copy, Check, Users, Gift, Share2, ChevronRight } from "lucide-react";
import { useAuthStore } from "@/store/auth";
import { apiFetch, copyTextToClipboard, getApiErrorMessage } from "@/lib/api";
import { BackButton } from "@/components/ui/BackButton";
import { AppLayout } from "@/components/layout/AppLayout";
import { useToast } from "@/hooks/use-toast";
import { useT } from "@/lib/i18n";

interface InviteCode {
  id: number;
  code: string;
  usedBy: number | null;
  usedAt: string | null;
  expiresAt: string | null;
  isActive: boolean;
  createdAt: string;
}

interface InviteStats {
  codes: InviteCode[];
  totalInvited: number;
  activeCode?: string;
}

interface GenerateInviteResponse {
  invite?: InviteCode;
  error?: string;
}

export default function InvitePage() {
  const t = useT();
  const { user } = useAuthStore();
  const { toast } = useToast();
  const [data, setData] = useState<InviteStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [error, setError] = useState("");

  const appUrl = import.meta.env.VITE_PUBLIC_APP_URL as string | undefined ?? window.location.origin;

  useEffect(() => {
    let active = true;
    void apiFetch("/api/invites/mine")
      .then(async response => {
        if (!response.ok) throw new Error(await getApiErrorMessage(response, "Could not load your invite codes."));
        const result = await response.json() as Partial<InviteStats>;
        if (!Array.isArray(result.codes)) throw new Error("The invite service returned an invalid response.");
        if (active) setData({ codes: result.codes, totalInvited: result.totalInvited ?? 0 });
      })
      .catch(error => {
        if (active) setError(error instanceof Error ? error.message : "Could not load your invite codes.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const generateCode = async () => {
    setGenerating(true);
    setError("");
    try {
      const res = await apiFetch("/api/invites/generate", {
        method: "POST",
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, "Failed to generate invite code."));
      const d = await res.json() as GenerateInviteResponse;
      const invite = d.invite;
      if (invite) {
        setData(prev => prev ? {
          ...prev,
          codes: [invite, ...prev.codes.filter(code => code.id !== invite.id)],
          activeCode: invite.code,
        } : { codes: [invite], totalInvited: 0, activeCode: invite.code });
      } else {
        setError(d.error ?? "Failed to generate invite code.");
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : "Network error. Please try again.");
    } finally {
      setGenerating(false);
    }
  };

  const copyLink = async (code: string) => {
    const url = `${appUrl}/signup?invite=${encodeURIComponent(code)}`;
    try {
      await copyTextToClipboard(url);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode(null), 2000);
    } catch {
      toast({ title: t("ui.couldNotCopyInviteLink", "Could not copy invite link"), description: t("ui.tryCopyingTheLinkFromThe", "Try copying the link from the field."), variant: "destructive" });
    }
  };

  const codes = Array.isArray(data?.codes) ? data.codes : [];
  const activeCode = codes.find(c => c.isActive && !c.usedBy);
  const usedCodes = codes.filter(c => c.usedBy);

  return (
    <AppLayout><div className="mx-auto max-w-2xl py-2">
      <div className="mb-8">
        <BackButton />
        <h1 className="text-2xl font-bold text-foreground">{t("ui.inviteCreators", "Invite creators")}</h1>
        <p className="text-muted-foreground text-sm mt-1">
          {t("ui.inviteCreatorsToQuillHiveWhenThey", "Invite creators to QuillHive. When they join, you both grow together.")}
        </p>
      </div>

      <div className="bg-gradient-to-br from-amber-500/10 to-amber-600/5 border border-amber-500/20 rounded-2xl p-6 mb-6">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 bg-amber-500/20 rounded-xl flex items-center justify-center">
            <Users className="w-5 h-5 text-amber-400" />
          </div>
          <div>
            <h2 className="text-foreground font-bold">{t("ui.yourInviteLink", "Your Invite Link")}</h2>
            <p className="text-muted-foreground text-xs">{data?.totalInvited ?? 0} {t("ui.creatorsJoinedViaYourInvites", "creators joined via your invites")}</p>
          </div>
        </div>

        {loading ? (
          <div className="h-12 bg-muted/40 rounded-xl animate-pulse" />
        ) : activeCode ? (
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1 basis-48 bg-muted/40 border border-border rounded-xl px-4 py-2.5 flex items-center gap-2 min-w-0">
              <Link2 className="w-4 h-4 text-muted-foreground shrink-0" />
              <span className="text-foreground text-sm font-mono truncate">
                {appUrl}/signup?invite={activeCode.code}
              </span>
            </div>
            <button
              onClick={() => copyLink(activeCode.code)}
              className="flex items-center gap-1.5 bg-amber-500 hover:bg-amber-400 text-black font-bold px-4 py-2.5 rounded-xl transition-colors whitespace-nowrap text-sm"
            >
              {copiedCode === activeCode.code ? (
                <><Check className="w-4 h-4" /> {t("common.copied", "Copied!")}</>
              ) : (
                <><Copy className="w-4 h-4" /> {t("common.copy", "Copy")}</>
              )}
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-muted-foreground text-sm">{t("ui.youDonTHaveAnActive", "You don't have an active invite code yet.")}</p>
            <button
              onClick={() => void generateCode()}
              disabled={generating}
              className="flex items-center gap-2 bg-amber-500 hover:bg-amber-400 text-black font-bold px-4 py-2 rounded-xl transition-colors text-sm disabled:opacity-60"
            >
              <Gift className="w-4 h-4" />
              {generating ? t("settings.generating", "Generating…") : t("ui.generateInviteLink", "Generate Invite Link")}
            </button>
          </div>
        )}

        {error && <p className="text-red-400 text-xs mt-2">{error}</p>}
      </div>

      <div className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-3 mb-6">
        {[
          { icon: Share2, label: t("ui.shareYourLink", "Share your link"), desc: t("ui.sendToCreatorsYouKnow", "Send to creators you know") },
          { icon: Users, label: t("ui.theyJoinQuillHive", "They join QuillHive"), desc: t("ui.newCreatorSignsUp", "New creator signs up") },
          { icon: Gift, label: t("ui.youBothGrow", "You both grow"), desc: t("ui.buildTheCommunityTogether", "Build the community together") },
        ].map(({ icon: Icon, label, desc }) => (
          <div key={label} className="bg-muted/40 border border-border rounded-xl p-4 text-center">
            <Icon className="w-5 h-5 text-amber-400 mx-auto mb-2" />
            <p className="text-foreground text-xs font-semibold">{label}</p>
            <p className="text-muted-foreground text-xs mt-1">{desc}</p>
          </div>
        ))}
      </div>

      {usedCodes.length > 0 && (
        <div>
          <h2 className="text-foreground font-semibold mb-4 flex items-center gap-2">
            <Users className="w-4 h-4 text-muted-foreground" />
            {t("ui.creatorsYouVeInvited", "Creators You've Invited")}
            <span className="text-xs text-muted-foreground font-normal">({usedCodes.length})</span>
          </h2>
          <div className="space-y-2">
            {usedCodes.map(code => (
              <div key={code.id} className="bg-muted/40 border border-border rounded-xl p-3 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 bg-amber-500/20 rounded-full flex items-center justify-center">
                    <Users className="w-4 h-4 text-amber-400" />
                  </div>
                  <div>
                    <p className="text-foreground text-sm font-medium">{t("ui.invitedCreator", "Invited creator")}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="mt-8 p-4 bg-muted/40 border border-border rounded-xl">
        <p className="text-muted-foreground text-xs text-center">
          {t("ui.wantToManageAllYourInvite", "Want to manage all your invite codes?")}{" "}
          <a href="/settings#invites" className="text-amber-400 hover:underline">
            {t("ui.goToSettingsInviteFriends", "Go to Settings → Invite Friends")}
          </a>
        </p>
      </div>

      {user && (
        <div className="mt-4 flex items-center justify-center gap-1 text-xs text-muted-foreground">
          <span>{t("ui.signedInAs", "Signed in as")}</span>
          <span className="text-muted-foreground font-medium">@{user.username}</span>
          <ChevronRight className="w-3 h-3" />
          <a href="/profile" className="text-amber-400 hover:underline">{t("ui.viewProfile", "View Profile")}</a>
        </div>
      )}
    </div></AppLayout>
  );
}
