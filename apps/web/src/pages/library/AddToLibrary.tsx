import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { BookOpen, X, Plus, Info, Clock3 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiFetch, apiUrl, getApiErrorMessage, getStoredToken } from "@/lib/api";
import { ImageUploadField } from "@/components/media/ImageUploadField";
import { BackButton } from "@/components/ui/BackButton";
import { useAuthStore } from "@/store/auth";
import { libraryEntryStatus } from "./LibraryPanels";
import { useT, useI18n } from "@/lib/i18n";

const CATEGORIES = [
  { key: "writing_literature", get label() { return useI18n.getState().t("ui.writingLiterature", "📝 Writing & Literature"); } },
  { key: "science_research", get label() { return useI18n.getState().t("ui.scienceResearch", "🔬 Science & Research"); } },
  { key: "technology_code", get label() { return useI18n.getState().t("ui.technologyCode", "💻 Technology & Code"); } },
  { key: "business_strategy", get label() { return useI18n.getState().t("ui.businessStrategy", "📊 Business & Strategy"); } },
  { key: "art_design", get label() { return useI18n.getState().t("ui.artDesign", "🎨 Art & Design"); } },
  { key: "music_audio", get label() { return useI18n.getState().t("ui.musicAudio", "🎵 Music & Audio"); } },
  { key: "film_motion", get label() { return useI18n.getState().t("ui.filmMotion", "🎬 Film & Motion"); } },
  { key: "philosophy_ideas", get label() { return useI18n.getState().t("ui.philosophyIdeas", "💡 Philosophy & Ideas"); } },
  { key: "history_culture", get label() { return useI18n.getState().t("ui.historyCulture", "🏛️ History & Culture"); } },
  { key: "education_learning", get label() { return useI18n.getState().t("ui.educationLearning", "📚 Education & Learning"); } },
  { key: "health_wellbeing", get label() { return useI18n.getState().t("ui.healthWellbeing", "🌿 Health & Wellbeing"); } },
  { key: "environment_nature", get label() { return useI18n.getState().t("ui.environmentNature", "🌍 Environment & Nature"); } },
  { key: "law_society", get label() { return useI18n.getState().t("ui.lawSociety", "⚖️ Law & Society"); } },
  { key: "language_communication", get label() { return useI18n.getState().t("ui.languageCommunication", "🗣️ Language & Communication"); } },
  { key: "open_reference", get label() { return useI18n.getState().t("ui.openReference", "📖 Open Reference"); } },
];

const CONTENT_TYPES = [
  { key: "article", get label() { return useI18n.getState().t("create.article", "Article"); } },
  { key: "audio", get label() { return useI18n.getState().t("library.contentTypes.audio", "Audio"); } },
  { key: "video", get label() { return useI18n.getState().t("library.contentTypes.video", "Video"); } },
  { key: "document", get label() { return useI18n.getState().t("library.contentTypes.document", "Document"); } },
  { key: "collection", get label() { return useI18n.getState().t("library.contentTypes.collection", "Collection"); } },
  { key: "reference", get label() { return useI18n.getState().t("library.contentTypes.reference", "Reference"); } },
];

const LICENSES = [
  { key: "cc_by", get label() { return useI18n.getState().t("ui.cCBYFreeWithAttribution", "CC BY - Free with attribution"); } },
  { key: "cc_by_sa", get label() { return useI18n.getState().t("ui.cCBYSAShareAlike", "CC BY-SA - Share alike"); } },
  { key: "cc_by_nc", get label() { return useI18n.getState().t("ui.cCBYNCNonCommercial", "CC BY-NC - Non-commercial"); } },
  { key: "cc0", get label() { return useI18n.getState().t("ui.cC0PublicDomain", "CC0 - Public domain"); } },
  { key: "all_rights_reserved", get label() { return useI18n.getState().t("ui.allRightsReserved", "© All Rights Reserved"); } },
];

interface FormState {
  title: string;
  summary: string;
  body: string;
  category: string;
  contentType: string;
  mediaUrl: string;
  externalUrl: string;
  thumbnailUrl: string;
  license: string;
  isPublic: boolean;
  tags: string[];
}

interface SourcePost {
  id: number;
  authorId: number;
  title?: string | null;
  content: string;
  excerpt?: string | null;
  type: string;
  imageUrl?: string | null;
  tags?: string[];
  isPublished: boolean;
  attachments?: Array<{ url?: string; mimeType?: string }>;
}

function postContentToText(content: string): string {
  return content
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li)>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export default function AddToLibrary() {
  const t = useT();
  const [, setLocation] = useLocation();
  const { user } = useAuthStore();
  const { toast } = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [sourcePostId, setSourcePostId] = useState<number | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState("");

  const [form, setForm] = useState<FormState>({
    title: "",
    summary: "",
    body: "",
    category: "open_reference",
    contentType: "article",
    mediaUrl: "",
    externalUrl: "",
    thumbnailUrl: "",
    license: "cc_by",
    isPublic: true,
    tags: [],
  });

  useEffect(() => {
    const postId = Number(new URLSearchParams(window.location.search).get("postId"));
    if (!Number.isInteger(postId) || postId <= 0) return;

    let active = true;
    setSourcePostId(postId);
    setSourceLoading(true);
    void apiFetch(`/api/posts/${postId}`)
      .then(async response => {
        if (!response.ok) throw new Error(await getApiErrorMessage(response, "Could not load the selected post."));
        const post = await response.json() as SourcePost;
        if (post.authorId !== user?.id) throw new Error("Only your own posts can be added to your Library.");
        if (!post.isPublished) throw new Error("Only published posts can be added to your Library.");

        const plainContent = postContentToText(post.content ?? "");
        const attachments = Array.isArray(post.attachments) ? post.attachments : [];
        const imageAttachment = attachments.find(item => item.mimeType?.toLowerCase().startsWith("image/"));
        const attachment = attachments.find(item =>
          /^(video|audio)\//i.test(item.mimeType ?? "") || /^(application\/pdf|text\/plain)/i.test(item.mimeType ?? ""),
        );
        const mimeType = attachment?.mimeType?.toLowerCase() ?? "";
        const contentType = mimeType.startsWith("video/") ? "video"
          : mimeType.startsWith("audio/") ? "audio"
          : mimeType ? "document" : "article";
        const summary = (post.excerpt ? postContentToText(post.excerpt) : plainContent).slice(0, 400);
        const thumbnailSource = post.imageUrl || imageAttachment?.url;
        const thumbnailUrl = thumbnailSource
          ? new URL(apiUrl(thumbnailSource), window.location.origin).toString()
          : "";
        const mediaUrl = attachment?.url
          ? new URL(apiUrl(attachment.url), window.location.origin).toString()
          : "";

        if (!active) return;
        setForm(current => ({
          ...current,
          title: post.title?.trim() || t("ui.post2", "Post #{{v1}}", { v1: post.id }),
          summary: summary.length >= 10 ? summary : "A published post from my QuillHive profile.",
          body: plainContent,
          category: post.type === "artwork" ? "art_design" : contentType === "video" ? "film_motion" : "writing_literature",
          contentType,
          mediaUrl,
          externalUrl: `${window.location.origin}/post/${post.id}`,
          thumbnailUrl,
          license: "all_rights_reserved",
          isPublic: true,
          tags: Array.isArray(post.tags) ? post.tags.slice(0, 10) : [],
        }));
      })
      .catch(error => {
        if (active) setSourceError(error instanceof Error ? error.message : "Could not load the selected post.");
      })
      .finally(() => {
        if (active) setSourceLoading(false);
      });

    return () => { active = false; };
  }, [user?.id]);

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm(prev => ({ ...prev, [key]: value }));
  }

  function addTag() {
    const tag = tagInput.trim().replace(/^#/, "").toLowerCase();
    if (!tag || form.tags.length >= 10 || form.tags.includes(tag)) return;
    set("tags", [...form.tags, tag]);
    setTagInput("");
  }

  function removeTag(tag: string) {
    set("tags", form.tags.filter(t => t !== tag));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title.trim() || !form.summary.trim() || !form.category) {
      toast({ title: t("ui.pleaseFillInAllRequiredFields", "Please fill in all required fields"), variant: "destructive" });
      return;
    }

    setSubmitting(true);
    const body: Record<string, unknown> = {
      title: form.title.trim(),
      summary: form.summary.trim(),
      category: form.category,
      contentType: form.contentType,
      license: form.license,
      isPublic: form.isPublic,
      tags: form.tags,
    };
    if (form.body.trim()) body.body = form.body;
    if (form.mediaUrl.trim()) body.mediaUrl = form.mediaUrl;
    if (form.externalUrl.trim()) body.externalUrl = form.externalUrl;
    if (form.thumbnailUrl.trim()) body.thumbnailUrl = form.thumbnailUrl;

    const res = await apiFetch("/api/library", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);

    setSubmitting(false);

    if (res?.ok) {
      const data = await res.json().catch(() => null);
      const entry = data?.entry ?? data ?? {};
      const status = libraryEntryStatus(entry);
      if (status === "approved" && entry.slug) {
        toast({ title: t("ui.entryApprovedAndLiveInThe", "Entry approved and live in the Library!") });
        setLocation(`/library/${entry.slug}`);
      } else {
        // Pending is the default for new submissions; never claim the entry
        // is public before a reviewer has approved it.
        toast({
          title: t("ui.submittedForReview", "Submitted for review"),
          description: t("ui.yourEntryIsPendingApprovalAnd", "Your entry is pending approval and is not public yet. We will notify you of the decision."),
        });
        setLocation("/library?tab=mine");
      }
    } else {
      const err = await res?.json().catch(() => null);
      toast({
        title: t("ui.failedToAddEntry", "Failed to add entry"),
        description: err?.error?.fieldErrors
          ? Object.values(err.error.fieldErrors).flat().join(", ")
          : typeof err?.error === "string"
            ? err.error
            : "Please check your inputs and try again.",
        variant: "destructive",
      });
    }
  }

  return (
    <AppLayout>
      <div className="max-w-2xl mx-auto py-8">
        <BackButton fallback="/library" />
        {sourceLoading && <p className="mb-4 text-sm text-muted-foreground">{t("ui.loadingYourPost", "Loading your post…")}</p>}
        {sourceError && <p role="alert" className="mb-4 text-sm text-destructive">{sourceError}</p>}
        {sourcePostId && !sourceLoading && !sourceError && (
          <p className="mb-4 text-sm text-muted-foreground">{t("ui.prefilledFromYourPostPublishingHere", "Prefilled from your post. Publishing here creates a separate public Library entry.")}</p>
        )}
        <div className="flex items-center gap-3 mb-8">
          <div className="p-2 bg-primary/10 rounded-xl">
            <BookOpen className="w-5 h-5 text-primary" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">{t("library.contribute", "Add to Library")}</h1>
            <p className="text-muted-foreground text-sm">
              {t("ui.onceApprovedYourContributionIsPublicly", "Once approved, your contribution is publicly indexed and credited to you.")}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Title */}
          <div className="space-y-1.5">
            <Label htmlFor="title">
              {t("cv.entryTitle", "Title")} <span className="text-destructive">*</span>
            </Label>
            <Input
              id="title"
              maxLength={200}
              value={form.title}
              onChange={e => set("title", e.target.value)}
              placeholder={t("ui.aClearDescriptiveTitleForYour", "A clear, descriptive title for your entry")}
              required
            />
            <p className="text-xs text-muted-foreground">{form.title.length}/200</p>
          </div>

          {/* Summary */}
          <div className="space-y-1.5">
            <Label htmlFor="summary">
              {t("ui.summary", "Summary")} <span className="text-destructive">*</span>
              <span className="text-xs text-muted-foreground ms-2">{t("ui.usedAsMetaDescriptionBySearch", "(used as meta description by search engines)")}</span>
            </Label>
            <Textarea
              id="summary"
              maxLength={400}
              rows={3}
              value={form.summary}
              onChange={e => set("summary", e.target.value)}
              placeholder={t("ui.13SentencesDescribingWhatThis", "1–3 sentences describing what this entry covers...")}
              required
            />
            <p className="text-xs text-muted-foreground">{form.summary.length}/400</p>
          </div>

          {/* Category & Content Type */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>{t("groups.category", "Category")} <span className="text-destructive">*</span></Label>
              <Select value={form.category} onValueChange={v => set("category", v)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CATEGORIES.map(c => (
                    <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>{t("ui.contentType", "Content Type")} <span className="text-destructive">*</span></Label>
              <Select value={form.contentType} onValueChange={v => set("contentType", v)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CONTENT_TYPES.map(c => (
                    <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Body */}
          <div className="space-y-1.5">
            <Label htmlFor="body">
              {t("ui.bodyContent", "Body Content")} <span className="text-muted-foreground text-xs">{t("ui.optionalForArticles", "(optional, for articles)")}</span>
            </Label>
            <Textarea
              id="body"
              rows={8}
              value={form.body}
              onChange={e => set("body", e.target.value)}
              placeholder={t("ui.writeYourFullArticleContentHere", "Write your full article content here...")}
              className="font-mono text-sm"
            />
          </div>

          {/* Media URL */}
          <div className="space-y-1.5">
            <Label htmlFor="mediaUrl">
              {t("ui.mediaURL", "Media URL")} <span className="text-muted-foreground text-xs">{t("ui.audioVideoDocumentLink", "(audio/video/document link)")}</span>
            </Label>
            <Input
              id="mediaUrl"
              type="url"
              value={form.mediaUrl}
              onChange={e => set("mediaUrl", e.target.value)}
              placeholder="https://..."
            />
          </div>

          {/* External URL */}
          <div className="space-y-1.5">
            <Label htmlFor="externalUrl">
              {t("ui.externalSourceURL", "External Source URL")} <span className="text-muted-foreground text-xs">{t("ui.optionalLink", "(optional link)")}</span>
            </Label>
            <Input
              id="externalUrl"
              type="url"
              value={form.externalUrl}
              onChange={e => set("externalUrl", e.target.value)}
              placeholder="https://..."
            />
          </div>

          {/* Thumbnail */}
          <div className="space-y-1.5">
            <ImageUploadField value={form.thumbnailUrl} onChange={thumbnailUrl => set("thumbnailUrl", thumbnailUrl)} category="library" label={t("ui.chooseThumbnailOptional", "Choose thumbnail (optional)")} />
          </div>

          {/* Tags */}
          <div className="space-y-1.5">
            <Label>{t("write.tags", "Tags")} <span className="text-muted-foreground text-xs">{t("ui.upTo10", "(up to 10)")}</span></Label>
            <div className="flex gap-2">
              <Input
                value={tagInput}
                onChange={e => setTagInput(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addTag(); } }}
                placeholder={t("ui.addATag", "Add a tag...")}
                maxLength={50}
                disabled={form.tags.length >= 10}
              />
              <Button type="button" variant="outline" onClick={addTag} disabled={form.tags.length >= 10}>
                <Plus className="w-4 h-4" />
              </Button>
            </div>
            {form.tags.length > 0 && (
              <div className="flex flex-wrap gap-2 mt-2">
                {form.tags.map(tag => (
                  <Badge key={tag} variant="secondary" className="gap-1">
                    #{tag}
                    <button type="button" onClick={() => removeTag(tag)} className="ms-0.5 hover:text-destructive">
                      <X className="w-3 h-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}
          </div>

          {/* License */}
          <div className="space-y-1.5">
            <Label>{t("library.licenseLabel", "License")}</Label>
            <Select value={form.license} onValueChange={v => set("license", v)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LICENSES.map(l => (
                  <SelectItem key={l.key} value={l.key}>{l.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Visibility */}
          <div className="flex items-center justify-between p-4 bg-muted/40 rounded-xl">
            <div className="flex items-start gap-3">
              <Info className="w-4 h-4 text-muted-foreground mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium">{t("ui.publicIndexedBySearchEngines", "Public - indexed by search engines")}</p>
                <p className="text-xs text-muted-foreground">
                  {form.isPublic
                    ? t("ui.afterApprovalGoogleAndOtherSearch", "After approval, Google and other search engines can index this entry. Your name will be credited.")
                    : t("ui.thisEntryWillNOTBeIndexed", "This entry will NOT be indexed by search engines or visible to non-logged-in users, even after approval.")}
                </p>
              </div>
            </div>
            <Switch
              checked={form.isPublic}
              onCheckedChange={v => set("isPublic", v)}
            />
          </div>

          {/* Submit */}
          <div className="flex items-center gap-3 pt-2">
            <Button type="submit" disabled={submitting || sourceLoading} className="min-h-11 flex-1">
              {submitting ? t("ui.submitting", "Submitting…") : t("ui.submitForReview", "Submit for review")}
            </Button>
            <Button type="button" variant="outline" onClick={() => setLocation("/library")}>
              {t("common.cancel", "Cancel")}
            </Button>
          </div>
        </form>
      </div>
    </AppLayout>
  );
}
