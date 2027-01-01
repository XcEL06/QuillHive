import { useState, useRef } from 'react';
import { useLocation } from 'wouter';
import { AppLayout } from '@/components/layout/AppLayout';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { useAuthStore } from '@/store/auth';
import { apiFetch, getApiErrorMessage, getStoredToken } from '@/lib/api';
import { Loader2, Zap, Wand2 } from 'lucide-react';
import { AttachmentPicker, type Attachment } from '@/components/post/AttachmentPicker';
import { BackButton } from '@/components/ui/BackButton';
import { SparkBackgroundPicker } from '@/components/sparks/SparkBackgroundPicker';
import { useT } from '@/lib/i18n';
import { useFeature } from '@/lib/features';

const MAX_CHARS = 280;

export default function SparksNew() {
  const [, navigate] = useLocation();
  const { user } = useAuthStore();
  const { toast } = useToast();
  const t = useT();
  const aiToolsAvailable = useFeature('ai_tools_enabled') && (user?.role === 'admin' || user?.role === 'super_admin');

  // Daily Spark prompt notifications deep-link here with ?prompt=…;
  // prefill it so the tap lands on a ready-to-answer composer.
  const [content, setContent] = useState(() => {
    try {
      return (new URLSearchParams(window.location.search).get('prompt') ?? '').slice(0, MAX_CHARS);
    } catch {
      return '';
    }
  });
  const [visibility, setVisibility] = useState<'public' | 'followers' | 'private'>('public');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [sparkBackground, setSparkBackground] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [makingPunchier, setMakingPunchier] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const remaining = MAX_CHARS - content.length;
  const counterColor = remaining <= 10 ? 'text-destructive' : remaining <= 40 ? 'text-amber-500' : 'text-muted-foreground';

  const handlePublish = async () => {
    if (!content.trim() && attachments.length === 0) return;
    setPublishing(true);
    try {
      const res = await apiFetch('/api/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: content.trim() || ' ', type: 'spark', visibility, sparkBackground, attachments, isPublished: true }),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Failed to publish'));
      toast({ title: t("ui.sparkPosted", "Spark posted") });
      navigate('/');
    } catch (e) {
      toast({ title: t("write.publishError", "Error"), description: (e as Error).message, variant: 'destructive' });
    } finally {
      setPublishing(false);
    }
  };

  const handleMakePunchier = async () => {
    if (!content.trim()) return;
    setMakingPunchier(true);
    try {
      const token = getStoredToken();
      const res = await apiFetch('/api/ai/improve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ content: content.trim(), focus: 'punchy' }),
      });
      if (res.ok) {
        const data = await res.json() as { result?: string; improved?: string };
        const improved = data.result ?? data.improved;
        if (improved) setContent(improved.slice(0, MAX_CHARS));
      }
    } catch {
      /* silent */
    } finally {
      setMakingPunchier(false);
    }
  };

  return (
    <AppLayout>
      <div className="max-w-xl mx-auto py-6">
        <BackButton />
        <div className="flex items-center gap-3 mb-6">
          <div className="w-9 h-9 rounded-xl bg-amber-500 flex items-center justify-center shrink-0">
            <Zap className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-lg font-bold">{t("ui.newSpark", "New Spark")}</h1>
            <p className="text-xs text-muted-foreground">{t("ui.shareAQuickBurstOfAn", "Share a quick burst of an idea")}</p>
          </div>
        </div>

        {/* Main compose card */}
        <div className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
          <div>
            <textarea
              ref={textareaRef}
              value={content}
              onChange={e => setContent(e.target.value.slice(0, MAX_CHARS))}
              placeholder={t("ui.whatSSparkingYourMind", "What's sparking your mind?")}
              rows={6}
              className="w-full resize-none bg-transparent px-4 pt-4 pb-2 text-base placeholder:text-muted-foreground focus:outline-none leading-relaxed"
            />
            <div className={`flex justify-end px-3 pb-2 text-xs font-mono font-medium tabular-nums ${counterColor}`}>
              {remaining}
            </div>
          </div>

          <div className="border-t border-border/50 px-4 py-3">
            <p className="mb-2 text-xs font-medium text-muted-foreground">{t('spark.background', 'Spark background')}</p>
            <SparkBackgroundPicker value={sparkBackground} onChange={setSparkBackground} previewText={content} />
          </div>

          {/* Toolbar */}
          <div className="flex flex-col gap-2 border-t border-border/50 px-3 py-2.5 md:flex-row md:items-center md:justify-between">
            <div className="relative z-50 flex min-w-0 flex-wrap items-center gap-1">
              <AttachmentPicker attachments={attachments} onChange={setAttachments} max={4} compact label={t("ui.media", "Media")} category="spark" />
              <div className="relative">
                <Select value={visibility} onValueChange={(value: 'public' | 'followers' | 'private') => setVisibility(value)}>
                  <SelectTrigger className="h-8 w-auto min-w-28 rounded-full border-0 bg-muted/50 px-3 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="z-50">
                    <SelectItem value="public">{t("groups.public", "Public")}</SelectItem>
                    <SelectItem value="followers">{t("profile.followers", "Followers")}</SelectItem>
                    <SelectItem value="private">{t("ui.onlyMe", "Only me")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2 md:justify-end">
              {aiToolsAvailable && (
              <button
                onClick={handleMakePunchier}
                disabled={!content.trim() || makingPunchier}
                className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-violet-600 transition-colors hover:bg-violet-50 disabled:opacity-50 dark:text-violet-400 dark:hover:bg-violet-950/40"
              >
                {makingPunchier ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                {t("ui.makeItPunchier", "Make it punchier")}
              </button>
              )}
              <Button variant="outline" size="sm" onClick={() => navigate('/')} className="h-8 rounded-xl">{t("common.cancel", "Cancel")}</Button>
              <Button
                size="sm"
                onClick={handlePublish}
                disabled={(!content.trim() && attachments.length === 0) || publishing || content.length > MAX_CHARS}
                className="h-8 rounded-xl bg-amber-500 px-5 text-white hover:bg-amber-600"
              >
                {publishing ? <><Loader2 className="w-3.5 h-3.5 animate-spin me-1.5" />{t("admin.nav.publishing", "Publishing")}</> : t("ui.spark", "⚡ Spark")}
              </Button>
            </div>
          </div>
        </div>

        <p className="text-xs text-muted-foreground text-center mt-3">{t("ui.sparksAreShortPunchyIdeasNo", "Sparks are short, punchy ideas. No title needed.")}</p>
      </div>
    </AppLayout>
  );
}
