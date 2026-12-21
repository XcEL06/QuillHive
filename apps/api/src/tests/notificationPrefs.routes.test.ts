import { createServer } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({
  select: vi.fn(),
  from: vi.fn(),
  where: vi.fn(),
  limit: vi.fn(),
  update: vi.fn(),
  set: vi.fn(),
  updateWhere: vi.fn(),
  returning: vi.fn(),
  store: { notificationPrefs: null as unknown },
  failWithMissingColumn: false,
}));

vi.mock("@workspace/db", () => ({
  db: {
    select: dbMocks.select,
    update: dbMocks.update,
  },
}));
vi.mock("@workspace/db/schema", () => ({ usersTable: { id: "id", notificationPrefs: "notificationPrefs" } }));
vi.mock("drizzle-orm", () => ({ eq: vi.fn(() => "user-id-condition") }));
vi.mock("../middleware/admin", () => ({
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as express.Request & { currentUser: { id: number } }).currentUser = { id: 42 };
    next();
  },
}));

import { notificationPrefsRouter, DEFAULT_PREFS } from "../features/notifications/notificationPrefs.routes";
import { mergeNotificationPrefs, resolveNotificationPrefs } from "../features/notifications/notificationPrefs";

const missingColumnError = () =>
  Object.assign(new Error('column "notification_prefs" does not exist'), { code: "42703" });

describe("notification preferences API", () => {
  let server: ReturnType<typeof createServer> | undefined;
  let origin = "";

  beforeEach(async () => {
    dbMocks.store.notificationPrefs = null;
    dbMocks.failWithMissingColumn = false;

    const selectBuilder = { from: dbMocks.from, where: dbMocks.where, limit: dbMocks.limit };
    dbMocks.select.mockReturnValue(selectBuilder);
    dbMocks.from.mockReturnValue(selectBuilder);
    dbMocks.where.mockReturnValue(selectBuilder);
    dbMocks.limit.mockImplementation(async () => {
      if (dbMocks.failWithMissingColumn) throw missingColumnError();
      return [{ notificationPrefs: dbMocks.store.notificationPrefs }];
    });

    let pendingSet: Record<string, unknown> = {};
    dbMocks.update.mockReturnValue({ set: dbMocks.set });
    dbMocks.set.mockImplementation((values: Record<string, unknown>) => {
      pendingSet = values;
      return { where: dbMocks.updateWhere };
    });
    dbMocks.updateWhere.mockReturnValue({ returning: dbMocks.returning });
    dbMocks.returning.mockImplementation(async () => {
      if (dbMocks.failWithMissingColumn) throw missingColumnError();
      dbMocks.store.notificationPrefs = pendingSet.notificationPrefs;
      return [{ notificationPrefs: dbMocks.store.notificationPrefs }];
    });

    const app = express();
    app.use(express.json());
    app.use("/api/notifications", notificationPrefsRouter);
    server = createServer(app);
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind a TCP port.");
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    if (server?.listening) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    server = undefined;
    vi.clearAllMocks();
  });

  const getPrefs = () => fetch(`${origin}/api/notifications/preferences`, {
    headers: { Authorization: "Bearer test" },
  });
  const patchPrefs = (body: unknown) => fetch(`${origin}/api/notifications/preferences`, {
    method: "PATCH",
    headers: { Authorization: "Bearer test", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  it("returns merged notification preferences for an authenticated user", async () => {
    const saved = { like: { inApp: false, push: true, email: false } };
    dbMocks.store.notificationPrefs = saved;

    const response = await getPrefs();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      preferences: { ...DEFAULT_PREFS, ...saved },
    });
  });

  it("persists false values across a save and reload (read-back)", async () => {
    const patch = await patchPrefs({ like: { inApp: false, push: false, email: false } });
    expect(patch.status).toBe(200);
    const patchBody = await patch.json() as any;
    expect(patchBody.preferences.like).toEqual({ inApp: false, push: false, email: false });

    // Simulated reload: defaults must not override the saved false values.
    const reload = await getPrefs();
    const reloadBody = await reload.json() as any;
    expect(reloadBody.preferences.like).toEqual({ inApp: false, push: false, email: false });
    expect(reloadBody.preferences.comment).toEqual(DEFAULT_PREFS.comment);
  });

  it("persists a single-channel toggle without resetting the other channels", async () => {
    await patchPrefs({ comment: { email: true } });
    const patch = await patchPrefs({ comment: { push: false } });
    expect(patch.status).toBe(200);
    const body = await patch.json() as any;
    expect(body.preferences.comment).toEqual({
      inApp: DEFAULT_PREFS.comment.inApp,
      push: false,
      email: true,
    });

    const reloadBody = await (await getPrefs()).json() as any;
    expect(reloadBody.preferences.comment.push).toBe(false);
    expect(reloadBody.preferences.comment.email).toBe(true);
  });

  it("honours legacy partial saved prefs channel-by-channel", () => {
    const merged = mergeNotificationPrefs({ like: { push: false } });
    expect(merged.like.push).toBe(false);
    expect(merged.like.inApp).toBe(DEFAULT_PREFS.like.inApp);
    expect(merged.like.email).toBe(DEFAULT_PREFS.like.email);
  });

  it("suppresses delivery at send time for saved false channels", () => {
    const saved = { like: { inApp: false, push: false, email: true } };
    expect(resolveNotificationPrefs(saved, "like")).toEqual({ inApp: false, push: false, email: true });
    // Partial legacy row: only push opted out, other channels keep defaults.
    const partial = resolveNotificationPrefs({ like: { push: false } }, "like");
    expect(partial.push).toBe(false);
    expect(partial.inApp).toBe(DEFAULT_PREFS.like.inApp);
  });

  it("surfaces a missing preferences column instead of masking it with defaults", async () => {
    dbMocks.failWithMissingColumn = true;

    const response = await getPrefs();

    expect(response.status).toBe(503);
    expect(((await response.json()) as any).error).toBe("notification_preferences_unavailable");
  });

  it("does not report a successful save when the notification preferences column is missing", async () => {
    dbMocks.failWithMissingColumn = true;

    const response = await patchPrefs({ like: { inApp: false, push: false, email: false } });

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "notification_preferences_unavailable",
      message: "Notification preferences cannot be saved until the database schema is updated.",
    });
  });
});
