import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { apiFetch, copyTextToClipboard, getApiErrorMessage } from '@/lib/api';
import { useT } from "@/lib/i18n";

const EVENTS = ['post.published', 'post.updated', 'user.followed', 'comment.created', 'mention.created'] as const;

type Webhook = {
  id: number;
  url: string;
  events: string;
  isActive: boolean;
  failureCount: number;
  lastDeliveryAt: string | null;
  lastSuccessAt: string | null;
};

type Delivery = {
  id: string;
  event: string;
  status: number | null;
  success: boolean | null;
  at: string | null;
};

function parseEvents(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Delivery rows, tolerant of field naming while the API settles. */
function parseDeliveries(payload: unknown): Delivery[] {
  const rows = isRecord(payload)
    ? (Array.isArray(payload.data) ? payload.data : Array.isArray(payload.deliveries) ? payload.deliveries : [])
    : Array.isArray(payload) ? payload : [];
  return rows.filter(isRecord).map((row, index) => {
    const statusRaw = row.statusCode ?? row.responseStatus ?? row.status;
    const successRaw = row.succeeded ?? row.success ?? row.ok ?? row.delivered;
    const atRaw = row.createdAt ?? row.attemptedAt ?? row.deliveredAt ?? row.at;
    return {
      id: String(row.id ?? index),
      event: String(row.event ?? row.eventType ?? row.type ?? ''),
      status: typeof statusRaw === 'number' ? statusRaw : null,
      success: typeof successRaw === 'boolean' ? successRaw : null,
      at: typeof atRaw === 'string' ? atRaw : null,
    };
  });
}

/** Per-user outbound webhooks (Settings, Creator tools). */
export function WebhooksSection() {
  const t = useT();
  const { toast } = useToast();
  const [hooks, setHooks] = useState<Webhook[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>(['post.published']);
  const [creating, setCreating] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [openDeliveriesId, setOpenDeliveriesId] = useState<number | null>(null);
  const [deliveries, setDeliveries] = useState<Record<number, Delivery[]>>({});
  const [deliveriesError, setDeliveriesError] = useState<Record<number, string>>({});

  const eventLabel = useCallback((event: string): string => {
    switch (event) {
      case 'post.published': return t('settings.webhookEventPostPublished', 'New post published');
      case 'post.updated': return t('settings.webhookEventPostUpdated', 'Post updated');
      case 'user.followed': return t('settings.webhookEventFollowed', 'Someone follows you');
      case 'comment.created': return t('settings.webhookEventComment', 'New comment on your post');
      case 'mention.created': return t('settings.webhookEventMention', 'Someone mentions you');
      case 'webhook.test': return t('settings.webhookEventTest', 'Test message');
      default: return event;
    }
  }, [t]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/me/webhooks');
      if (!res.ok) throw new Error(await getApiErrorMessage(res, t('settings.webhookLoadFailed', 'Could not load webhooks.')));
      const data = await res.json() as { data?: Webhook[] };
      setHooks(Array.isArray(data.data) ? data.data : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.webhookLoadFailed', 'Could not load webhooks.'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  const create = async () => {
    if (!url.trim() || events.length === 0) {
      toast({ title: t("ui.addAURLAndPickAt", "Add a URL and pick at least one event"), variant: 'destructive' });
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
      if (!res.ok) throw new Error(data.message || data.error || t("ui.couldNotCreateWebhook", "Could not create webhook"));
      if (data.data?.secret) setRevealedSecret(data.data.secret);
      setUrl('');
      toast({ title: t("ui.webhookCreated", "Webhook created") });
      void load();
    } catch (err) {
      toast({ title: t("ui.couldNotCreateWebhook", "Could not create webhook"), description: err instanceof Error ? err.message : undefined, variant: 'destructive' });
    } finally {
      setCreating(false);
    }
  };

  const patch = async (hook: Webhook, body: Record<string, unknown>) => {
    setBusyKey(`${hook.id}:patch`);
    try {
      const res = await apiFetch(`/api/me/webhooks/${hook.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, t("ui.couldNotUpdateWebhook", "Could not update webhook")));
      toast({ title: body.isActive ? t('settings.webhookResumed', 'Webhook resumed') : t('settings.webhookPaused', 'Webhook paused') });
      void load();
    } catch (err) {
      toast({ title: t("ui.couldNotUpdateWebhook", "Could not update webhook"), description: err instanceof Error ? err.message : undefined, variant: 'destructive' });
    } finally {
      setBusyKey(null);
    }
  };

  const remove = async (hook: Webhook) => {
    if (!window.confirm(t("ui.deleteTheWebhookFor", "Delete the webhook for {{v1}}?", { v1: hook.url }))) return;
    setBusyKey(`${hook.id}:delete`);
    try {
      const res = await apiFetch(`/api/me/webhooks/${hook.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, t("ui.couldNotDeleteWebhook", "Could not delete webhook")));
      setHooks((prev) => prev.filter((row) => row.id !== hook.id));
      toast({ title: t("ui.webhookDeleted", "Webhook deleted") });
    } catch (err) {
      toast({ title: t("ui.couldNotDeleteWebhook", "Could not delete webhook"), description: err instanceof Error ? err.message : undefined, variant: 'destructive' });
    } finally {
      setBusyKey(null);
    }
  };

  const sendTest = async (hook: Webhook) => {
    setBusyKey(`${hook.id}:test`);
    try {
      const res = await apiFetch(`/api/me/webhooks/${hook.id}/test`, { method: 'POST' });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, t('settings.webhookTestFailed', 'Could not send the test')));
      const data = await res.json().catch(() => ({})) as Record<string, unknown>;
      const inner = isRecord(data.data) ? data.data : data;
      const delivered = inner.succeeded ?? inner.success ?? inner.ok ?? inner.delivered;
      if (delivered === false) {
        const status = inner.statusCode ?? inner.responseStatus ?? inner.status;
        toast({
          title: t('settings.webhookTestNotDelivered', 'Test sent, but your address did not accept it'),
          description: typeof status === 'number' ? `HTTP ${status}` : undefined,
          variant: 'destructive',
        });
      } else {
        toast({ title: t('settings.webhookTestSent', 'Test sent. Check your tool received it.') });
      }
      if (openDeliveriesId === hook.id) void loadDeliveries(hook, true);
      void load();
    } catch (err) {
      toast({ title: t('settings.webhookTestFailed', 'Could not send the test'), description: err instanceof Error ? err.message : undefined, variant: 'destructive' });
    } finally {
      setBusyKey(null);
    }
  };

  const rotateSecret = async (hook: Webhook) => {
    if (!window.confirm(t('settings.webhookRotateConfirm', 'Create a new secret? The old secret stops working straight away, so update your tool right after.'))) return;
    setBusyKey(`${hook.id}:rotate`);
    try {
      const res = await apiFetch(`/api/me/webhooks/${hook.id}/rotate-secret`, { method: 'POST' });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, t('settings.webhookRotateFailed', 'Could not rotate the secret')));
      const data = await res.json().catch(() => ({})) as Record<string, unknown>;
      const inner = isRecord(data.data) ? data.data : data;
      if (typeof inner.secret === 'string') setRevealedSecret(inner.secret);
      toast({ title: t('settings.webhookSecretRotated', 'New secret created. Update your tool with it.') });
    } catch (err) {
      toast({ title: t('settings.webhookRotateFailed', 'Could not rotate the secret'), description: err instanceof Error ? err.message : undefined, variant: 'destructive' });
    } finally {
      setBusyKey(null);
    }
  };

  const loadDeliveries = async (hook: Webhook, silent = false) => {
    if (!silent) setBusyKey(`${hook.id}:deliveries`);
    setDeliveriesError((prev) => ({ ...prev, [hook.id]: '' }));
    try {
      const res = await apiFetch(`/api/me/webhooks/${hook.id}/deliveries`);
      if (!res.ok) throw new Error(await getApiErrorMessage(res, t('settings.webhookDeliveriesFailed', 'Could not load deliveries')));
      const parsed = parseDeliveries(await res.json().catch(() => ({})));
      setDeliveries((prev) => ({ ...prev, [hook.id]: parsed }));
    } catch (err) {
      setDeliveriesError((prev) => ({ ...prev, [hook.id]: err instanceof Error ? err.message : t('settings.webhookDeliveriesFailed', 'Could not load deliveries') }));
    } finally {
      if (!silent) setBusyKey(null);
    }
  };

  const toggleDeliveries = (hook: Webhook) => {
    if (openDeliveriesId === hook.id) {
      setOpenDeliveriesId(null);
      return;
    }
    setOpenDeliveriesId(hook.id);
    void loadDeliveries(hook);
  };

  const copySecret = async () => {
    if (!revealedSecret) return;
    try {
      await copyTextToClipboard(revealedSecret);
      toast({ title: t("settings.webhookSecretCopied", "Webhook secret copied") });
    } catch {
      toast({ title: t("settings.couldNotCopyTheSecretCopy", "Could not copy the secret. Copy it from the field instead."), variant: 'destructive' });
    }
  };

  const safetyPoints = [
    t("settings.webhookSafetyOwnEvents", "Only events from your own account are sent, never anyone else's."),
    t('settings.webhookSafetyHttps', 'Use a public https address that you control.'),
    t('settings.webhookSafetySecret', 'Each message is signed with your secret. Your tool should check the signature before trusting it.'),
    t('settings.webhookSafetyAutoPause', 'If deliveries keep failing, the webhook pauses itself after 10 failures.'),
  ];

  return (
    <div className="space-y-4 border-t border-border pt-6">
      <div>
        <h3 className="font-medium">{t("ui.webhooks", "Webhooks")}</h3>
        <div className="mt-2 rounded-xl border border-border/60 bg-muted/20 p-4">
          <p className="text-sm font-medium">{t('settings.webhookWhatTitle', 'What is a webhook?')}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {t('settings.webhookWhatBody', 'A webhook is automation for developers and tools like Zapier or Make. When something happens on your account, QuillHive sends a signed message to a web address you control. For example, your tool could share every new post to another site automatically.')}
          </p>
          <p className="mt-2 text-sm text-muted-foreground">
            {t('settings.webhookWhoNot', 'Most creators do not need this. If you do not use Zapier, Make or your own server, you can safely ignore webhooks.')}
          </p>
          <p className="mt-3 text-sm font-medium">{t('settings.webhookSafetyTitle', 'Staying safe')}</p>
          <ul className="mt-1 list-disc space-y-1 ps-5 text-sm text-muted-foreground">
            {safetyPoints.map((point) => <li key={point}>{point}</li>)}
          </ul>
        </div>
      </div>

      {revealedSecret && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 space-y-2">
          <p className="text-sm font-medium">{t("ui.copyThisSigningSecretNowIt", "Copy this signing secret now, it won't be shown again.")}</p>
          <code className="block break-all rounded-md bg-background px-3 py-2 text-xs">{revealedSecret}</code>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => void copySecret()}>{t("settings.copySecret", "Copy secret")}</Button>
            <Button size="sm" variant="ghost" onClick={() => setRevealedSecret(null)}>{t("common.dismiss", "Dismiss")}</Button>
          </div>
        </div>
      )}

      <div className="space-y-3 rounded-xl border border-border/60 bg-card p-4">
        <div className="space-y-1.5">
          <Label htmlFor="webhook-url">{t("ui.endpointURL", "Endpoint URL")}</Label>
          <Input id="webhook-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/quillhive-webhook" maxLength={500} />
        </div>
        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium">{t("ui.events", "Events")}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {EVENTS.map((event) => (
              <label key={event} className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={events.includes(event)}
                  onChange={(e) => setEvents((prev) => e.target.checked ? [...prev, event] : prev.filter((row) => row !== event))}
                />
                <span>{eventLabel(event)} <code className="text-[11px] text-muted-foreground">{event}</code></span>
              </label>
            ))}
          </div>
        </fieldset>
        <Button type="button" className="rounded-xl" disabled={creating} onClick={() => void create()}>
          {creating ? t("ui.creating_8c4f12", "Creating…") : t("ui.addWebhook", "Add webhook")}
        </Button>
      </div>

      {loading && hooks.length === 0 && <p className="text-sm text-muted-foreground">{t("ui.loadingWebhooks", "Loading webhooks…")}</p>}
      {!loading && error && (
        <div role="alert">
          <p className="text-sm text-destructive">{error}</p>
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => void load()}>{t("common.retry", "Retry")}</Button>
        </div>
      )}
      {!loading && !error && hooks.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("ui.noWebhooksYet", "No webhooks yet.")}</p>
      )}
      <div className="space-y-2">
        {hooks.map((hook) => {
          const busy = busyKey?.startsWith(`${hook.id}:`) ?? false;
          const deliveriesOpen = openDeliveriesId === hook.id;
          return (
            <div key={hook.id} className="rounded-xl border border-border px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{hook.url}</p>
                  <p className="text-xs text-muted-foreground">
                    {parseEvents(hook.events).map(eventLabel).join(', ') || t("ui.noEvents", "No events")}
                    {' · '}{hook.isActive ? t("settings.activeStatus", "Active") : t("ui.paused", "Paused")}
                    {hook.failureCount > 0 ? t("ui.failures", "· {{v1}} failures", { v1: hook.failureCount }) : ''}
                    {hook.lastSuccessAt ? t("ui.lastSuccess", "· last success {{v1}}", { v1: new Date(hook.lastSuccessAt).toLocaleString() }) : ''}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void sendTest(hook)}>
                    {busyKey === `${hook.id}:test` ? t('settings.webhookSendingTest', 'Sending test…') : t('settings.webhookSendTest', 'Send test')}
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void rotateSecret(hook)}>
                    {busyKey === `${hook.id}:rotate` ? t('settings.webhookRotating', 'Rotating…') : t('settings.webhookRotateSecret', 'Rotate secret')}
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy} aria-expanded={deliveriesOpen} onClick={() => toggleDeliveries(hook)}>
                    {deliveriesOpen ? t('settings.webhookHideDeliveries', 'Hide deliveries') : t('settings.webhookRecentDeliveries', 'Recent deliveries')}
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void patch(hook, { isActive: !hook.isActive })}>
                    {busyKey === `${hook.id}:patch` ? t("settings.working", "Working…") : hook.isActive ? t("ui.pause", "Pause") : t("ui.resume", "Resume")}
                  </Button>
                  <Button type="button" size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => void remove(hook)}>{t("common.delete", "Delete")}</Button>
                </div>
              </div>
              {deliveriesOpen && (
                <div className="mt-3 border-t border-border/60 pt-3">
                  {busyKey === `${hook.id}:deliveries` && (
                    <p className="text-sm text-muted-foreground">{t('settings.webhookLoadingDeliveries', 'Loading deliveries…')}</p>
                  )}
                  {deliveriesError[hook.id] && (
                    <div role="alert">
                      <p className="text-sm text-destructive">{deliveriesError[hook.id]}</p>
                      <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => void loadDeliveries(hook)}>{t("common.retry", "Retry")}</Button>
                    </div>
                  )}
                  {!busyKey && !deliveriesError[hook.id] && (deliveries[hook.id]?.length ?? 0) === 0 && (
                    <p className="text-sm text-muted-foreground">{t('settings.webhookNoDeliveries', 'No deliveries yet.')}</p>
                  )}
                  {(deliveries[hook.id]?.length ?? 0) > 0 && (
                    <ul className="max-h-64 space-y-1.5 overflow-y-auto">
                      {deliveries[hook.id].map((delivery) => (
                        <li key={delivery.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                          <span>{delivery.at ? new Date(delivery.at).toLocaleString() : ''}</span>
                          <span className="text-foreground">{delivery.event ? eventLabel(delivery.event) : ''}</span>
                          {delivery.event && <code className="text-[11px]">{delivery.event}</code>}
                          {delivery.status != null && <span>HTTP {delivery.status}</span>}
                          {delivery.success != null && (
                            <span className={delivery.success ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'}>
                              {delivery.success ? t('settings.webhookDelivered', 'Delivered') : t('settings.webhookDeliveryFailed', 'Failed')}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
