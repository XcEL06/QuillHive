import { createServer } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  selectQueue: [] as unknown[][],
  updateReturning: [] as unknown[],
  deleteReturning: [] as unknown[],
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
      execute: vi.fn().mockResolvedValue(undefined),
      update: vi.fn(() => ({
        set: () => ({
          where: () => ({
            returning: () => Promise.resolve(state.updateReturning),
            then: (resolve: (value: unknown) => unknown) => resolve(undefined),
          }),
        }),
      })),
      delete: vi.fn(() => ({
        where: () => ({
          returning: () => Promise.resolve(state.deleteReturning),
        }),
      })),
    },
  };
});
vi.mock("@workspace/db/schema", () => ({
  notificationsTable: {
    id: "id", userId: "userId", actorId: "actorId", type: "type",
    isRead: "isRead", createdAt: "createdAt",
  },
  usersTable: { id: "id", username: "username", displayName: "displayName", avatarUrl: "avatarUrl" },
}));
vi.mock("drizzle-orm", () => ({
  and: (...args: unknown[]) => ({ and: args }),
  count: () => "count",
  desc: (arg: unknown) => ({ desc: arg }),
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
  inArray: (a: unknown, b: unknown) => ({ inArray: [a, b] }),
  lt: (a: unknown, b: unknown) => ({ lt: [a, b] }),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ sql: strings, values }),
}));
vi.mock("../middleware/admin", () => ({
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as express.Request & { currentUser: { id: number } }).currentUser = { id: 42 };
    next();
  },
}));

import notificationsRouter from "../routes/notifications";

describe("notifications API", () => {
  let server: ReturnType<typeof createServer> | undefined;
  let origin = "";

  beforeEach(async () => {
    state.selectQueue = [];
    state.updateReturning = [];
    state.deleteReturning = [];
    const app = express();
    app.use(express.json());
    app.use("/api/notifications", notificationsRouter);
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

  it("returns the unread count for the badge", async () => {
    state.selectQueue = [[{ total: 3 }]];
    const res = await fetch(`${origin}/api/notifications/count`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ unread: 3 });
  });

  it("lists notifications with batched actors and null actor for system rows", async () => {
    state.selectQueue = [
      [
        { id: 2, userId: 42, actorId: null, type: "system", message: "Boost ended", isRead: false },
        { id: 1, userId: 42, actorId: 5, type: "follow", message: "followed you", isRead: true },
      ],
      [{ id: 5, username: "ada", displayName: "Ada", avatarUrl: null }],
    ];
    const res = await fetch(`${origin}/api/notifications?limit=50`);
    expect(res.status).toBe(200);
    const body = await res.json() as Array<{ id: number; actor: unknown }>;
    expect(body[0].actor).toBeNull();
    expect(body[1].actor).toMatchObject({ username: "ada" });
  });

  it("marks one notification read and returns the remaining unread count", async () => {
    state.updateReturning = [{ id: 7 }];
    state.selectQueue = [[{ total: 2 }]];
    const res = await fetch(`${origin}/api/notifications/7/read`, { method: "PATCH" });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ success: true, unread: 2 });
  });

  it("returns 404 when marking a notification the user does not own", async () => {
    state.updateReturning = [];
    const res = await fetch(`${origin}/api/notifications/7/read`, { method: "PATCH" });
    expect(res.status).toBe(404);
  });

  it("rejects invalid notification ids", async () => {
    const res = await fetch(`${origin}/api/notifications/abc/read`, { method: "PATCH" });
    expect(res.status).toBe(400);
    const deleteRes = await fetch(`${origin}/api/notifications/-1`, { method: "DELETE" });
    expect(deleteRes.status).toBe(400);
  });

  it("returns 404 when deleting a notification the user does not own", async () => {
    state.deleteReturning = [];
    const res = await fetch(`${origin}/api/notifications/7`, { method: "DELETE" });
    expect(res.status).toBe(404);
  });

  it("marks all read through every supported alias", async () => {
    for (const [method, path] of [["POST", "/read"], ["PATCH", "/read-all"], ["POST", "/read-all"]] as const) {
      const res = await fetch(`${origin}/api/notifications${path}`, { method });
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ success: true, unread: 0 });
    }
  });
});
