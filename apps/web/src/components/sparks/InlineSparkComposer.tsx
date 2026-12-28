import { useState } from 'react';
import { Link } from 'wouter';
import { Zap, Loader2 } from 'lucide-react';
import { apiFetch, getApiErrorMessage } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { useFeature } from '@/lib/features';

const MAX_CHARS = 280;

/** Inline Spark composer restored on Home: quick text Spark without
 *  leaving the feed. Full composer (media/background/visibility) stays
 *  at /sparks/new. Renders nothing when quick_posts_enabled is off. */
export function InlineSparkComposer({ onPosted }: { onPosted?: () => void }) {
  const quickPostsEnabled = useFeature('quick_posts_enabled');
  const { toast } = useToast();
  const [content, setContent] = useState('');
  const [publishing, setPublishing] = useState(false);

  if (!quickPostsEnabled) return null;

  const publish = async () => {
    if (!content.trim() || publishing) return;
    setPublishing(true);
    try {
      const res = await apiFetch('/api/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: content.trim(), type: 'spark', visibility: 'public', isPublished: true }),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Failed to publish Spark'));
      setContent('');
      toast({ title: 'Spark posted' });
      onPosted?.();
    } catch (e) {
      toast({ title: 'Error', description: (e as Error).message, variant: 'destructive' });
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="mb-3 rounded-xl border border-border/70 bg-card p-3" data-testid="inline-spark-composer">
      <label htmlFor="inline-spark-input" className="sr-only">Share a Spark</label>
      <textarea
        id="inline-spark-input"
        value={content}
        onChange={(e) => setContent(e.target.value.slice(0, MAX_CHARS))}
        placeholder="What's sparking your mind?"
        rows={2}
        className="w-full resize-none bg-transparent text-[15px] outline-none placeholder:text-muted-foreground"
      />
      <div className="mt-1 flex items-center justify-between gap-2">
        <Link href="/sparks/new" className="text-xs font-medium text-muted-foreground hover:text-primary hover:underline">
          Add media or background →
        </Link>
        <div className="flex items-center gap-2">
          <span className={`text-xs tabular-nums ${MAX_CHARS - content.length <= 10 ? 'text-destructive' : 'text-muted-foreground'}`}>
            {MAX_CHARS - content.length}
          </span>
          <button
            type="button"
            onClick={() => void publish()}
            disabled={!content.trim() || publishing}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 text-sm font-semibold text-white transition-opacity disabled:opacity-40"
          >
            {publishing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Zap className="h-4 w-4" aria-hidden="true" />}
            Spark
          </button>
        </div>
      </div>
    </div>
  );
}
