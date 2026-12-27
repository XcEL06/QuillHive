import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { useT } from "@/lib/i18n";

/**
 * Bookmark toggle shared by post detail and the Sparks viewer (PostCard
 * has its own inline version). Initial state comes from the payload's
 * `isSaved` when the API sends it and tolerates its absence.
 */
export function useSavePost(postId: number | null | undefined, initialSaved?: boolean | null) {
  const { toast } = useToast();
  const t = useT();
  const [isSaved, setIsSaved] = useState(Boolean(initialSaved));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setIsSaved(Boolean(initialSaved));
  }, [postId, initialSaved]);

  const toggleSave = useCallback(async () => {
    if (!postId || saving) return;
    setSaving(true);
    const next = !isSaved;
    try {
      const res = await apiFetch(`/api/posts/${postId}/save`, {
        method: next ? "POST" : "DELETE",
      });
      // 409 on save = already saved server-side; treat as saved.
      if (!res.ok && !(next && res.status === 409)) {
        const data = await res.json().catch(() => null) as { error?: string } | null;
        throw new Error(data?.error || `Request failed (HTTP ${res.status}).`);
      }
      setIsSaved(next);
      window.dispatchEvent(new CustomEvent("quillhive:saved-changed"));
      toast({ title: next ? t("post.saved", "Saved") : t("post.removedFromSaved", "Removed from saved") });
    } catch (error) {
      toast({
        title: t("post.saveFailed", "Failed to update saved posts"),
        description: error instanceof Error ? error.message : t("post.pleaseTryAgain", "Please try again."),
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  }, [postId, saving, isSaved, toast, t]);

  return { isSaved, saving, toggleSave };
}
