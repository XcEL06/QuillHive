import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  selectQueue: [] as unknown[][],
  inserts: [] as Array<{ table: string; values: Record<string, unknown> }>,
  insertReturning: [] as unknown[],
  updates: [] as Array<{ table: string; values: Record<string, unknown> }>,
  updateReturning: [] as unknown[],
  fetchCalls: [] as Array<{ url: string; init: { headers: Record<string, string>; body: string } }>,
  fetchStatus: 200,
}));

vi.mock("@workspace/db", () => {
  const selectBuilder = () => {
    const result = state.selectQueue.shift() ?? [];
    const builder: Record<string, unknown> = {};
    builder.from = () => builder;
    builder.where = () => builder;
    builder.orderBy = () => builder;
    builder.limit = () => Promise.resolve(result);
    builder.then = (resolve: (value: unknown) => unknown) => resolve(result);
    return builder;
  };
  return {
    db: {
      select: vi.fn(() => selectBuilder()),
      insert: vi.fn((table: { __name: string }) => ({
        values: (values: Record<string, unknown>) => {
          state.inserts.push({ table: table.__name, values });
          return {
            returning: () => Promise.resolve(state.insertReturning),
            then: (resolve: (value: unknown) => unknown) => resolve(undefined),
          };
        },
      })),
      update: vi.fn((table: { __name: string }) => ({
        set: (values: Record<string, unknown>) => {
          state.updates.push({ table: table.__name, values });
          return {
            where: () => ({
              returning: () => Promise.resolve(state.updateReturning),
              then: (resolve: (value: unknown) => unknown) => resolve(undefined),
            }),
          };
        },
      })),
      delete: vi.fn(() => ({
        where: () => Promise.resolve(undefined),
      })),
    },
  };
});
vi.mock("@workspace/db/schema", () => ({
  webhooksTable: {
    __name: "webhooks",
    id: "id", userId: "userId", url: "url", secret: "secret", events: "events",
    isActive: "isActive", failureCount: "failureCount",
    lastDeliveryAt: "lastDeliveryAt", lastSuccessAt: "lastSuccessAt", createdAt: "createdAt",
  },
  webhookDeliveriesTable: {
    __name: "webhook_deliveries",
    id: "id", webhookId: "webhookId", eventType: "eventType", attemptedAt: "attemptedAt",
  },
}));
vi.mock("drizzle-orm", () => ({
  and: (...args: unknown[]) => ({ and: args }),
  desc: (arg: unknown) => ({ desc: arg }),
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ sql: strings, values }),
}));
vi.mock("../middleware/admin", () => ({
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as express.Request & { currentUser: { id: number } }).currentUser = { id: 42 };
    next();
  },
}));
vi.mock("../middleware/rateLimit", () => ({
  rateLimit: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));
vi.mock("../lib/ssrf", () => ({
  assertPublicHttpUrl: vi.fn(async () => undefined),
  SsrfBlockedError: class SsrfBlockedError extends Error {},
  fetchPublicHttpUrl: vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
    state.fetchCalls.push({ url, init });
    return { response: { status: state.fetchStatus, ok: state.fetchStatus >= 200 && state.fetchStatus < 300 } };
  }),
  readResponseTextCapped: vi.fn(async () => ({ text: "ok" })),
}));
vi.mock("../lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { webhooksRouter } from "../features/distribution/webhooks.routes";
import {
  dispatchWebhook,
  MAX_WEBHOOKS_PER_USER,
  SUBSCRIBABLE_WEBHOOK_EVENTS,
} from "../features/distribution/webhooks.service";

const hook = {
  id: 7,
  userId: 42,
  url: "https://example.com/hook",
  secret: "whsec_oldsecret",
  events: JSON.stringify(["post.published", "mention.created"]),
  isActive: true,
  failureCount: 0,
  lastDeliveryAt: null,
  lastSuccessAt: null,
  createdAt: new Date(),
};

describe("creator webhooks", () => {
  let server: ReturnType<typeof createServer> | undefined;
  let origin = "";

  beforeEach(async () => {
    state.selectQueue = [];
    state.inserts = [];
    state.insertReturning = [];
    state.updates = [];
    state.updateReturning = [];
    state.fetchCalls = [];
    state.fetchStatus = 200;
    const app = express();
    app.use(express.json());
    app.use("/api/me/webhooks", webhooksRouter);
    server = createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind a TCP port.");
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    }
    server = undefined;
    vi.clearAllMocks();
  });

  const post = (path: string, body?: unknown) => fetch(`${origin}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  it("allows subscribing to mention.created alongside the original events", () => {
    expect([...SUBSCRIBABLE_WEBHOOK_EVENTS]).toEqual([
      "post.published",
      "post.updated",
      "user.followed",
      "comment.created",
      "mention.created",
    ]);
    expect(MAX_WEBHOOKS_PER_USER).toBe(10);
  });

  it("creates a webhook subscribed to mention.created", async () => {
    state.selectQueue = [[{ count: 0 }]];
    state.insertReturning = [{ id: 9, url: "https://example.com/hook", events: '["mention.created"]' }];
    const res = await post("/api/me/webhooks", {
      url: "https://example.com/hook",
      events: ["mention.created"],
    });
    expect(res.status).toBe(201);
    const body = await res.json() as { data: { secret: string } };
    expect(body.data.secret).toMatch(/^whsec_/);
    expect(state.inserts).toHaveLength(1);
    expect(state.inserts[0].values.events).toBe('["mention.created"]');
  });

  it("rejects subscribing to internal-only events", async () => {
    const res = await post("/api/me/webhooks", {
      url: "https://example.com/hook",
      events: ["webhook.test"],
    });
    expect(res.status).toBe(400);
    expect(state.inserts).toHaveLength(0);
  });

  it("caps webhooks at 10 per user with a human error", async () => {
    state.selectQueue = [[{ count: 10 }]];
    const res = await post("/api/me/webhooks", {
      url: "https://example.com/hook",
      events: ["post.published"],
    });
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string; message: string };
    expect(body.error).toBe("webhook_limit_reached");
    expect(body.message).toContain("10");
    expect(state.inserts).toHaveLength(0);
  });

  it("sends a signed webhook.test delivery to the owned hook only and records it", async () => {
    state.selectQueue = [[hook]];
    const res = await post("/api/me/webhooks/7/test");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      data: { webhookId: 7, event: "webhook.test", succeeded: true, status: 200 },
    });
    expect(state.fetchCalls).toHaveLength(1);
    expect(state.fetchCalls[0].url).toBe(hook.url);
    expect(state.fetchCalls[0].init.headers["X-QuillHive-Event"]).toBe("webhook.test");
    const expectedSignature = createHmac("sha256", hook.secret)
      .update(state.fetchCalls[0].init.body)
      .digest("hex");
    expect(state.fetchCalls[0].init.headers["X-QuillHive-Signature"]).toBe(expectedSignature);
    expect(JSON.parse(state.fetchCalls[0].init.body)).toMatchObject({
      event: "webhook.test",
      data: { webhookId: 7, test: true },
    });
    const delivery = state.inserts.find((i) => i.table === "webhook_deliveries");
    expect(delivery?.values).toMatchObject({
      webhookId: 7,
      eventType: "webhook.test",
      responseStatus: 200,
      succeeded: true,
    });
  });

  it("reports a failed test delivery instead of erroring", async () => {
    state.selectQueue = [[hook]];
    state.fetchStatus = 500;
    const res = await post("/api/me/webhooks/7/test");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      data: { webhookId: 7, event: "webhook.test", succeeded: false, status: 500 },
    });
  });

  it("does not test a webhook the user does not own", async () => {
    state.selectQueue = [[]];
    const res = await post("/api/me/webhooks/7/test");
    expect(res.status).toBe(404);
    expect(state.fetchCalls).toHaveLength(0);
    expect(state.inserts).toHaveLength(0);
  });

  it("rotates the secret and returns the new one once", async () => {
    state.selectQueue = [[hook]];
    state.updateReturning = [{ id: 7 }];
    const res = await post("/api/me/webhooks/7/rotate-secret");
    expect(res.status).toBe(200);
    const body = await res.json() as { data: { id: number; secret: string } };
    expect(body.data.id).toBe(7);
    expect(body.data.secret).toMatch(/^whsec_/);
    expect(body.data.secret).not.toBe(hook.secret);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].values.secret).toBe(body.data.secret);
  });

  it("does not rotate a webhook the user does not own", async () => {
    state.selectQueue = [[]];
    const res = await post("/api/me/webhooks/7/rotate-secret");
    expect(res.status).toBe(404);
    expect(state.updates).toHaveLength(0);
  });

  it("dispatches only to hooks subscribed to the event", async () => {
    const other = { ...hook, id: 8, url: "https://example.com/other", events: JSON.stringify(["comment.created"]) };
    state.selectQueue = [[hook, other]];
    await dispatchWebhook({ userId: 42, event: "mention.created", data: { postId: 3 } });
    expect(state.fetchCalls).toHaveLength(1);
    expect(state.fetchCalls[0].url).toBe(hook.url);
    expect(state.fetchCalls[0].init.headers["X-QuillHive-Event"]).toBe("mention.created");
  });

  it("wires every subscribable event at its source", () => {
    const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
    const postService = read("src/features/posts/post.service.ts");
    expect(postService).toContain('event: "post.published"');
    expect(postService).toContain('post.isPublished ? "post.updated" : "post.published"');
    expect(postService).toContain('event: "comment.created"');
    expect(read("src/features/posts/post.controller.ts")).toContain('event: "comment.created"');
    expect(read("src/features/profiles/profile.controller.ts")).toContain('event: "user.followed"');
    expect(read("src/features/scheduling/scheduling.service.ts")).toContain('event: "post.published"');
    expect(read("src/lib/queue/worker.ts")).toContain('event: "post.published"');
    expect(read("src/features/mentions/mentions.routes.ts")).toContain('event: "mention.created"');
  });
});
