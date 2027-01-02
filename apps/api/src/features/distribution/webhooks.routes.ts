import { Router, type IRouter, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { webhooksTable, webhookDeliveriesTable } from "@workspace/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  deliverWebhookToHook,
  generateWebhookSecret,
  MAX_WEBHOOKS_PER_USER,
  SUBSCRIBABLE_WEBHOOK_EVENTS,
} from "./webhooks.service";
import { requireAuth } from "../../middleware/admin";
import { assertPublicHttpUrl, SsrfBlockedError } from "../../lib/ssrf";
import { rateLimit } from "../../middleware/rateLimit";

const ALLOWED_EVENTS = SUBSCRIBABLE_WEBHOOK_EVENTS;

const createWebhookSchema = z.object({
  url: z.string().url().max(500),
  events: z.array(z.enum(ALLOWED_EVENTS)).min(1),
});

const updateWebhookSchema = z.object({
  url: z.string().url().max(500).optional(),
  events: z.array(z.enum(ALLOWED_EVENTS)).min(1).optional(),
  isActive: z.boolean().optional(),
});

function getOwnerUserId(req: Request): number | null {
  const reqWithUser = req as Request & { currentUser?: { id?: number } };
  const v = reqWithUser.currentUser?.id;
  return typeof v === "number" ? v : null;
}

async function assertWebhookUrlAllowed(url: string, res: Response): Promise<boolean> {
  try {
    await assertPublicHttpUrl(url);
    return true;
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      res.status(400).json({ error: "invalid_webhook_url", message: err.message });
      return false;
    }
    throw err;
  }
}

export const webhooksRouter: IRouter = Router();
webhooksRouter.use(requireAuth);
webhooksRouter.use(rateLimit({ windowMs: 60_000, max: 60, prefix: "webhooks-crud" }));

webhooksRouter.get("/", async (req: Request, res: Response) => {
  const userId = getOwnerUserId(req);
  if (!userId) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const rows = await db
    .select({
      id: webhooksTable.id,
      url: webhooksTable.url,
      events: webhooksTable.events,
      isActive: webhooksTable.isActive,
      failureCount: webhooksTable.failureCount,
      lastDeliveryAt: webhooksTable.lastDeliveryAt,
      lastSuccessAt: webhooksTable.lastSuccessAt,
      createdAt: webhooksTable.createdAt,
    })
    .from(webhooksTable)
    .where(eq(webhooksTable.userId, userId))
    .orderBy(desc(webhooksTable.createdAt));
  res.json({ data: rows });
});

webhooksRouter.post("/", async (req: Request, res: Response) => {
  const userId = getOwnerUserId(req);
  if (!userId) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const parsed = createWebhookSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input", details: parsed.error.flatten() });
    return;
  }
  if (!(await assertWebhookUrlAllowed(parsed.data.url, res))) return;
  const [existing] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(webhooksTable)
    .where(eq(webhooksTable.userId, userId));
  if ((existing?.count ?? 0) >= MAX_WEBHOOKS_PER_USER) {
    res.status(400).json({
      error: "webhook_limit_reached",
      message: `You can have at most ${MAX_WEBHOOKS_PER_USER} webhooks. Delete one before adding another.`,
    });
    return;
  }
  const secret = generateWebhookSecret();
  const [row] = await db
    .insert(webhooksTable)
    .values({
      userId,
      url: parsed.data.url,
      secret,
      events: JSON.stringify(parsed.data.events),
    })
    .returning();
  res.status(201).json({ data: { id: row.id, url: row.url, events: row.events, secret } });
});

webhooksRouter.patch("/:id", async (req: Request, res: Response) => {
  const userId = getOwnerUserId(req);
  if (!userId) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }
  const parsed = updateWebhookSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input", details: parsed.error.flatten() });
    return;
  }
  if (parsed.data.url !== undefined && !(await assertWebhookUrlAllowed(parsed.data.url, res))) return;
  const updates: Record<string, unknown> = {};
  if (parsed.data.url !== undefined) updates["url"] = parsed.data.url;
  if (parsed.data.events !== undefined) updates["events"] = JSON.stringify(parsed.data.events);
  if (parsed.data.isActive !== undefined) updates["isActive"] = parsed.data.isActive;
  await db
    .update(webhooksTable)
    .set(updates)
    .where(and(eq(webhooksTable.id, id), eq(webhooksTable.userId, userId)));
  res.json({ ok: true });
});

webhooksRouter.delete("/:id", async (req: Request, res: Response) => {
  const userId = getOwnerUserId(req);
  if (!userId) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }
  await db.delete(webhooksTable).where(and(eq(webhooksTable.id, id), eq(webhooksTable.userId, userId)));
  res.status(204).end();
});

webhooksRouter.get("/:id/deliveries", async (req: Request, res: Response) => {
  const userId = getOwnerUserId(req);
  if (!userId) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }
  const [hook] = await db
    .select()
    .from(webhooksTable)
    .where(and(eq(webhooksTable.id, id), eq(webhooksTable.userId, userId)));
  if (!hook) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  const rows = await db
    .select()
    .from(webhookDeliveriesTable)
    .where(eq(webhookDeliveriesTable.webhookId, id))
    .orderBy(desc(webhookDeliveriesTable.attemptedAt))
    .limit(50);
  res.json({ data: rows });
});

async function getOwnedWebhook(req: Request, res: Response) {
  const userId = getOwnerUserId(req);
  if (!userId) {
    res.status(401).json({ error: "unauthorized" });
    return null;
  }
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "invalid_id" });
    return null;
  }
  const [hook] = await db
    .select()
    .from(webhooksTable)
    .where(and(eq(webhooksTable.id, id), eq(webhooksTable.userId, userId)));
  if (!hook) {
    res.status(404).json({ error: "not_found" });
    return null;
  }
  return hook;
}

// Send a signed webhook.test event to this hook only, so the owner can
// verify their endpoint and signature checking. The delivery is recorded
// like any other, and the result is returned either way.
webhooksRouter.post("/:id/test", async (req: Request, res: Response) => {
  const hook = await getOwnedWebhook(req, res);
  if (!hook) return;
  const result = await deliverWebhookToHook(hook, "webhook.test", {
    webhookId: hook.id,
    test: true,
  });
  res.json({ data: result });
});

// Replace the signing secret. The new secret is returned once here and
// is not readable again afterwards.
webhooksRouter.post("/:id/rotate-secret", async (req: Request, res: Response) => {
  const hook = await getOwnedWebhook(req, res);
  if (!hook) return;
  const secret = generateWebhookSecret();
  const [row] = await db
    .update(webhooksTable)
    .set({ secret })
    .where(and(eq(webhooksTable.id, hook.id), eq(webhooksTable.userId, hook.userId)))
    .returning({ id: webhooksTable.id });
  if (!row) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({ data: { id: row.id, secret } });
});
