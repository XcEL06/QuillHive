import { attachmentIcon, type Attachment } from './AttachmentPicker';
import { Download } from 'lucide-react';
import { apiUrl, mediaThumb } from '@/lib/api';
import { useT } from "@/lib/i18n";

interface AttachmentListProps {
  attachments: Attachment[];
  /** Row-feed treatment: square cells, capped single image, 16:9 video. */
  row?: boolean;
}

export function AttachmentList({ attachments, row = false }: AttachmentListProps) {
  const t = useT();
  if (!attachments || attachments.length === 0) return null;
  const resolveUrl = (url: string) => {
    if (!url) return '#';
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    return apiUrl(url);
  };

  const images = attachments.filter((a) => a.mimeType.startsWith('image/'));
  const videos = attachments.filter((a) => a.mimeType.startsWith('video/'));
  const audios = attachments.filter((a) => a.mimeType.startsWith('audio/'));
  const docs = attachments.filter((a) => !a.mimeType.startsWith('image/') && !a.mimeType.startsWith('video/') && !a.mimeType.startsWith('audio/'));

  return (
    <div className="space-y-3">
      {images.length > 0 && (
        <div className={`grid gap-2 ${images.length === 1 ? 'grid-cols-1' : images.length === 2 ? 'grid-cols-2' : row ? (images.length === 3 ? 'grid-cols-3' : 'grid-cols-2') : 'grid-cols-2 md:grid-cols-3'}`}>
          {images.map((a, i) => (
            <a key={`img-${i}`} href={resolveUrl(a.url)} target="_blank" rel="noopener noreferrer" className={`block overflow-hidden rounded-2xl bg-muted ring-1 ring-inset ring-border/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${row && images.length > 1 ? 'aspect-square' : ''}`}>
              <img src={mediaThumb(a.url, 800)} alt={a.filename || t("ui.attachment_44290c", "attachment")} loading="lazy" decoding="async" className={row ? (images.length === 1 ? 'w-full max-h-[420px] object-cover' : 'h-full w-full object-cover') : 'w-full h-full object-cover max-h-96'} />
            </a>
          ))}
        </div>
      )}
      {videos.map((a, i) => (
        <video key={`vid-${i}`} controls preload="none" className={row ? 'aspect-video w-full rounded-2xl bg-black object-cover ring-1 ring-inset ring-border/50' : 'max-h-96 w-full rounded-2xl bg-black ring-1 ring-inset ring-border/50'}>
          <source src={resolveUrl(a.url)} type={a.mimeType} />
        </video>
      ))}
      {audios.map((a, i) => (
        <div key={`aud-${i}`} className="rounded-2xl bg-muted/60 p-3 ring-1 ring-inset ring-border/50">
          <p className="text-xs text-muted-foreground mb-1.5 truncate">{a.filename || t("library.contentTypes.audio", "Audio")}</p>
          <audio controls preload="none" className="w-full">
            <source src={resolveUrl(a.url)} type={a.mimeType} />
          </audio>
        </div>
      ))}
      {docs.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {docs.map((a, i) => {
            const Icon = attachmentIcon(a.mimeType);
            return (
              <a
                key={`doc-${i}`}
                href={resolveUrl(a.url)}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2.5 rounded-2xl border border-border/70 bg-muted/40 p-2.5 transition-colors hover:border-primary/40 hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="w-9 h-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center flex-shrink-0">
                  <Icon className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground truncate">{a.filename || t("ui.attachment", "Attachment")}</p>
                  <p className="text-xs text-muted-foreground">{a.mimeType}</p>
                </div>
                <Download className="w-4 h-4 text-muted-foreground flex-shrink-0" />
              </a>
            );
          })}
        </div>
      )}
    </div>
  );
}
