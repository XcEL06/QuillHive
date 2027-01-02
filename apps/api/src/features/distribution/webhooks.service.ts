import { createHmac, randomBytes } from "crypto";
import { db } from "@workspace/db";
import { webhooksTable, webhookDeliveriesTable } from "@workspace/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { logger } from "../../lib/logger";
import { fetchPublicHttpUrl, readResponseTextCapped } from "../../lib/ssrf";

export type WebhookEvent =
  | "post.published"
  | "post.updated"
  | "user.followed"
  | "comment.created"
  | "mention.created"
  | "warning.issued"
  | "job.created"
  | "group.promoted"
  | "webhook.test";

// Events a user can subscribe a webhook to from Settings. Internal-only
// events (warning.issued, job.created, group.promoted, webhook.test) are
// dispatched by the server and are not subscribable.
export const SUBSCRIBABLE_WEBHOOK_EVENTS = [
  "post.published",
  "post.updated",
  "user.followed",
  "comment.created",
  "mention.created",
] as const;

export const MAX_WEBHOOKS_PER_USER = 10;

type WebhookRow = typeof webhooksTable.$inferSelect;

interface DispatchOptions {
  userId: number;
  event: WebhookEvent;
  data: Record<string, unknown>;
}

export interface WebhookDeliveryResult {
  webhookId: number;
  event: WebhookEvent;
  succeeded: boolean;
  status: number | null;
}

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString("hex")}`;
}

function signPayload(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

// Deliver one event to one hook: sign, POST, record the delivery row and
// update the hook's delivery stats. Shared by dispatchWebhook (fan-out to
// a user's subscribed hooks) and the test-delivery endpoint (one hook).
export async function deliverWebhookToHook(
  hook: WebhookRow,
  event: WebhookEvent,
  data: Record<string, unknown>,
): Promise<WebhookDeliveryResult> {
  const payload = JSON.stringify({ event, createdAt: new Date().toISOString(), data });
  const signature = signPayload(hook.secret, payload);
  let status: number | null = null;
  let body = "";
  let succeeded = false;
  try {
    // SSRF guard on every dispatch (the URL may have been stored
    // before validation existed, or DNS may now resolve privately).
    // Redirects are not followed, so a public URL cannot bounce
    // the request into a private address.
    const { response: r } = await fetchPublicHttpUrl(
      hook.url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-QuillHive-Event": event,
          "X-QuillHive-Signature": signature,
        },
        body: payload,
        signal: AbortSignal.timeout(5000),
      },
      { maxRedirects: 0 },
    );
    status = r.status;
    body = (await readResponseTextCapped(r, 500)).text;
    succeeded = r.ok;
  } catch (err) {
    body = err instanceof Error ? err.message.slice(0, 500) : "delivery_error";
    logger.warn({ err, webhookId: hook.id }, "webhook_delivery_failed");
  }

  await db.insert(webhookDeliveriesTable).values({
    webhookId: hook.id,
    eventType: event,
    payload,
    responseStatus: status,
    responseBody: body,
    succeeded,
  });

  await db
    .update(webhooksTable)
    .set({
      lastDeliveryAt: new Date(),
      lastSuccessAt: succeeded ? new Date() : hook.lastSuccessAt,
      failureCount: succeeded ? 0 : sql`${webhooksTable.failureCount} + 1`,
      isActive: !succeeded && hook.failureCount + 1 >= 10 ? false : hook.isActive,
    })
    .where(eq(webhooksTable.id, hook.id));

  return { webhookId: hook.id, event, succeeded, status };
}

export async function dispatchWebhook({ userId, event, data }: DispatchOptions): Promise<void> {
  try {
    const hooks = await db
      .select()
      .from(webhooksTable)
      .where(and(eq(webhooksTable.userId, userId), eq(webhooksTable.isActive, true)));

    const matching = hooks.filter((h) => {
      try {
        const events: unknown = JSON.parse(h.events);
        return Array.isArray(events) && events.includes(event);
      } catch {
        return false;
      }
    });
    if (matching.length === 0) return;

    await Promise.all(matching.map((hook) => deliverWebhookToHook(hook, event, data)));
  } catch (err) {
    logger.error({ err, event, userId }, "webhook_dispatch_failed");
  }
}
