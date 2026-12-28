import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { apiFetch, getApiErrorMessage } from '@/lib/api';

const EVENTS = ['post.published', 'post.updated', 'user.followed', 'comment.created'] as const;

type Webhook = {
  id: number;
  url: string;
  events: string;
  isActive: boolean;
  failureCount: number;
  lastDeliveryAt: string | null;
  lastSuccessAt: string | null;
};

function parseEvents(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Per-user outbound webhooks (Settings → Creator tools). */
export function WebhooksSection() {
  const { toast } = useToast();
  const [hooks, setHooks] = useState<Webhook[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>(['post.published']);
  const [creating, setCreating] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/me/webhooks');
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load webhooks.'));
      const data = await res.json() as { data?: Webhook[] };
      setHooks(Array.isArray(data.data) ? data.data : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load webhooks.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const create = async () => {
    if (!url.trim() || events.length === 0) {
      toast({ title: 'Add a URL and pick at least one event', variant: 'destructive' });
      return;
    }
    setCreating(true);
    try {
      const res = await apiFetch('/api/me/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim(), events }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'Could not create webhook.');
      if (data.data?.secret) setRevealedSecret(data.data.secret);
      setUrl('');
      toast({ title: 'Webhook created' });
      void load();
    } catch (err) {
      toast({ title: 'Could not create webhook', description: err instanceof Error ? err.message : undefined, variant: 'destructive' });
    } finally {
      setCreating(false);
    }
  };

  const patch = async (hook: Webhook, body: Record<string, unknown>) => {
    try {
      const res = await apiFetch(`/api/me/webhooks/${hook.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not update webhook.'));
      void load();
    } catch (err) {
      toast({ title: 'Could not update webhook', description: err instanceof Error ? err.message : undefined, variant: 'destructive' });
    }
  };

  const remove = async (hook: Webhook) => {
    if (!window.confirm(`Delete the webhook for ${hook.url}?`)) return;
    try {
      const res = await apiFetch(`/api/me/webhooks/${hook.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not delete webhook.'));
      setHooks((prev) => prev.filter((row) => row.id !== hook.id));
      toast({ title: 'Webhook deleted' });
    } catch (err) {
      toast({ title: 'Could not delete webhook', description: err instanceof Error ? err.message : undefined, variant: 'destructive' });
    }
  };

  return (
    <div className="space-y-4 border-t border-border pt-6">
      <div>
        <h3 className="font-medium">Webhooks</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          Send your own events (new posts, comments, follows) to a URL you control.
          Each delivery is signed with your webhook secret — verify it before trusting the payload.
        </p>
      </div>

      {revealedSecret && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 space-y-2">
          <p className="text-sm font-medium">Copy this signing secret now — it won't be shown again.</p>
          <code className="block break-all rounded-md bg-background px-3 py-2 text-xs">{revealedSecret}</code>
          <Button size="sm" variant="ghost" onClick={() => setRevealedSecret(null)}>Dismiss</Button>
        </div>
      )}

      <div className="space-y-3 rounded-xl border border-border/60 bg-card p-4">
        <div className="space-y-1.5">
          <Label htmlFor="webhook-url">Endpoint URL</Label>
          <Input id="webhook-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/quillhive-webhook" maxLength={500} />
        </div>
        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium">Events</legend>
          <div className="flex flex-wrap gap-3">
            {EVENTS.map((event) => (
              <label key={event} className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={events.includes(event)}
                  onChange={(e) => setEvents((prev) => e.target.checked ? [...prev, event] : prev.filter((row) => row !== event))}
                />
                {event}
              </label>
            ))}
          </div>
        </fieldset>
        <Button type="button" className="rounded-xl" disabled={creating} onClick={() => void create()}>
          {creating ? 'Creating…' : 'Add webhook'}
        </Button>
      </div>

      {loading && hooks.length === 0 && <p className="text-sm text-muted-foreground">Loading webhooks…</p>}
      {!loading && error && hooks.length === 0 && (
        <div role="alert">
          <p className="text-sm text-destructive">{error}</p>
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {!loading && !error && hooks.length === 0 && (
        <p className="text-sm text-muted-foreground">No webhooks yet.</p>
      )}
      <div className="space-y-2">
        {hooks.map((hook) => (
          <div key={hook.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border px-4 py-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{hook.url}</p>
              <p className="text-xs text-muted-foreground">
                {parseEvents(hook.events).join(', ') || 'No events'}
                {' · '}{hook.isActive ? 'Active' : 'Paused'}
                {hook.failureCount > 0 ? ` · ${hook.failureCount} failures` : ''}
                {hook.lastSuccessAt ? ` · last success ${new Date(hook.lastSuccessAt).toLocaleString()}` : ''}
              </p>
            </div>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => void patch(hook, { isActive: !hook.isActive })}>
                {hook.isActive ? 'Pause' : 'Resume'}
              </Button>
              <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => void remove(hook)}>Delete</Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
