import { useState } from "react";
import { Paperclip } from "lucide-react";
import { apiFetch } from "@/lib/api";
import toast from "react-hot-toast";
import { useT } from "@/lib/i18n";

/**
 * Support attachments are private: /api/file/:id requires the Bearer token,
 * so a plain link would 401. Fetch with auth and open as a blob URL.
 */
export function SupportAttachment({ fileId }: { fileId: number }) {
  const t = useT();
  const [loading, setLoading] = useState(false);
  const open = async () => {
    setLoading(true);
    try {
      const token = localStorage.getItem("qh_token");
      const res = await apiFetch(`/api/file/${fileId}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error("Could not open attachment");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      toast.error(t("ui.couldNotOpenAttachment", "Could not open attachment"));
    } finally {
      setLoading(false);
    }
  };
  return (
    <button
      type="button"
      onClick={() => void open()}
      disabled={loading}
      className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline disabled:opacity-50"
    >
      <Paperclip className="h-3.5 w-3.5" />
      {loading ? t("ui.opening", "Opening…") : t("ui.viewPrivateAttachment", "View private attachment")}
    </button>
  );
}
