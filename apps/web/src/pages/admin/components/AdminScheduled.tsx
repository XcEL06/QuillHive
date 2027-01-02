import { useEffect, useState } from "react";
import { Timestamp } from "@/lib/postTimestamp";
import { Button } from "@/components/ui/button";
import { Eye } from "lucide-react";
import type { AdminProps } from "./types";
import { useAdminFetch } from "../hooks/useAdminFetch";
import AdminInspectDrawer, { type InspectTarget } from "./AdminInspectDrawer";
import { useT } from "@/lib/i18n";

export default function AdminScheduled({ token, toast, currentUser }: AdminProps) {
  const t = useT();
  const fetchAdmin = useAdminFetch(token);
  const [scheduled, setScheduled] = useState<any[]>([]);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  const load = () => void fetchAdmin("/api/admin/scheduled-posts")
    .then((d) => setScheduled(Array.isArray(d?.scheduled) ? d.scheduled : []))
    .catch((err) => toast({ title: t("admin.couldNotLoadScheduledPosts", "Could not load scheduled posts"), description: err.message, variant: "destructive" }));
  useEffect(load, [fetchAdmin]);
  const publish = async (id: number, title?: string) => {
    if (!window.confirm(t("admin.publishNowAheadOfItsScheduled", "Publish \"{{v1}}\" now, ahead of its scheduled time? It becomes visible immediately.", { v1: title || `post #${id}` }))) return;
    try {
      await fetchAdmin(`/api/admin/scheduled-posts/${id}/publish`, { method: "PATCH" });
      toast({ title: t("admin.postPublished", "Post published") });
      load();
    } catch (err: any) {
      toast({ title: t("admin.couldNotPublishPost", "Could not publish post"), description: err.message, variant: "destructive" });
    }
  };
  return (
    <section className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-sm">
      <div className="border-b border-border/70 px-4 py-3 sm:px-5">
        <h2 className="text-sm font-semibold">{t("admin.nav.scheduled", "Scheduled posts")}</h2>
        <p className="text-xs text-muted-foreground">{t("admin.waitingForTheirPublishTimeOpen", "Waiting for their publish time. Open one to inspect it inline before it goes live.")}</p>
      </div>
      <div className="divide-y divide-border/60">
        {scheduled.length === 0
          ? <p className="p-6 text-center text-sm text-muted-foreground">{t("admin.noScheduledPosts", "No scheduled posts.")}</p>
          : scheduled.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-3 sm:gap-3 sm:px-5">
              <span className="min-w-0 flex-1">
                <button type="button" onClick={() => setInspectTarget({ kind: "post", id: p.id })}
                  aria-label={t("ui.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: p.title || `post ${p.id}` })}
                  className="block max-w-full text-start hover:underline">
                  <span className="block truncate text-sm font-medium">{p.title || "(untitled)"}</span>
                </button>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                  {p.authorId
                    ? <button type="button" className="font-medium text-primary hover:underline" onClick={() => setInspectTarget({ kind: "user", id: p.authorId })}>{p.authorDisplayName || t("admin.account2", "Account #{{v1}}", { v1: p.authorId })}</button>
                    : p.authorDisplayName} · {p.scheduledAt && <Timestamp value={p.scheduledAt} mode="datetime" />}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                <Button size="sm" variant="outline" className="h-8 px-2.5 text-xs" onClick={() => setInspectTarget({ kind: "post", id: p.id })} aria-label={t("ui.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: p.title || `post ${p.id}` })} title={t("ui.inspectInsideAdmin", "Inspect {{v1}} inside Admin", { v1: p.title || `post ${p.id}` })}><Eye className="me-1 h-3.5 w-3.5" aria-hidden="true" />{t("admin.inspect", "Inspect")}</Button>
                {currentUser.role === "super_admin"
                  ? <Button size="sm" className="h-8 px-2.5 text-xs" aria-label={`${t("admin.publishNow", "Publish now")}: ${p.title || `post ${p.id}`}`} title={`${t("admin.publishNow", "Publish now")}: ${p.title || `post ${p.id}`}`} onClick={() => publish(p.id, p.title)}>{t("admin.publishNow", "Publish now")}</Button>
                  : <span className="text-xs text-muted-foreground">{t("admin.superAdminPublishes", "QuillHive team publishes")}</span>}
              </span>
            </div>
          ))}
      </div>
      <AdminInspectDrawer target={inspectTarget} onClose={() => setInspectTarget(null)} onChanged={load} token={token} toast={toast} currentUser={currentUser} />
    </section>
  );
}
