import { createServer } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  store: {
    profileVisibility: "public",
    trustScoreVisibility: "public",
    trustScoreDisplay: "score_level",
    showEmail: false,
    showWebsite: true,
    showLocation: true,
    showPostsToEveryone: true,
    allowMessagesFromAnyone: false,
    showInSearch: true,
  } as Record<string, unknown>,
  invalidateUserCache: vi.fn(async () => {}),
  deleteCachePattern: vi.fn(async () => {}),
  memDeletePattern: vi.fn(() => {}),
}));

vi.mock("@workspace/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: async () => [{ ...mocks.store }],
      }),
    }),
    update: () => ({
      set: (updates: Record<string, unknown>) => ({
        where: () => ({
          returning: async () => {
            // Apply only the fields sent, like a partial SQL UPDATE.
            const { updatedAt: _ignored, ...fields } = updates;
            Object.assign(mocks.store, fields);
            return [{ ...mocks.store }];
          },
        }),
      }),
    }),
  },
}));
vi.mock("@workspace/db/schema", () => ({
  usersTable: new Proxy({}, { get: (_t, prop) => String(prop) }),
}));
vi.mock("drizzle-orm", () => ({ eq: vi.fn(() => "condition") }));
vi.mock("../lib/auth-types", () => ({
  getViewerId: (req: express.Request) =>
    req.headers.authorization === "Bearer owner" ? 42 : null,
}));
vi.mock("../lib/cache", () => ({ deleteCachePattern: mocks.deleteCachePattern }));
vi.mock("../lib/memCache", () => ({ memDeletePattern: mocks.memDeletePattern }));
vi.mock("../features/profiles/profile.service", () => ({
  invalidateUserCache: mocks.invalidateUserCache,
}));

import { privacyRouter } from "../features/profiles/privacy.routes";

describe("trust visibility settings persistence", () => {
  let server: ReturnType<typeof createServer> | undefined;
  let origin = "";

  beforeEach(async () => {
    Object.assign(mocks.store, {
      profileVisibility: "public",
      trustScoreVisibility: "public",
      trustScoreDisplay: "score_level",
      showEmail: false,
      showWebsite: true,
      showLocation: true,
      showPostsToEveryone: true,
      allowMessagesFromAnyone: false,
      showInSearch: true,
    });
    vi.clearAllMocks();
    const app = express();
    app.use(express.json());
    app.use("/api/users/me/privacy", privacyRouter);
    server = createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind.");
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) =>
        server!.close((error) => (error ? reject(error) : resolve())),
      );
    }
    server = undefined;
  });

  const patch = (body: unknown, auth = "Bearer owner") =>
    fetch(`${origin}/api/users/me/privacy`, {
      method: "PATCH",
      headers: { Authorization: auth, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const get = () =>
    fetch(`${origin}/api/users/me/privacy`, { headers: { Authorization: "Bearer owner" } });

  it("defaults are public score+level", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.trustScoreVisibility).toBe("public");
    expect(body.trustScoreDisplay).toBe("score_level");
  });

  it("partial save changes only the sent field and returns the verified row", async () => {
    const res = await patch({ trustScoreVisibility: "mutuals" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.trustScoreVisibility).toBe("mutuals");
    // Nothing else was wiped or reset.
    expect(body.trustScoreDisplay).toBe("score_level");
    expect(body.profileVisibility).toBe("public");
    expect(body.showWebsite).toBe(true);
    expect(body.showEmail).toBe(false);

    const res2 = await patch({ trustScoreDisplay: "level_only" });
    const body2 = (await res2.json()) as Record<string, unknown>;
    expect(body2.trustScoreDisplay).toBe("level_only");
    expect(body2.trustScoreVisibility).toBe("mutuals");

    const reread = (await (await get()).json()) as Record<string, unknown>;
    expect(reread.trustScoreVisibility).toBe("mutuals");
    expect(reread.trustScoreDisplay).toBe("level_only");
  });

  it("saving trust visibility invalidates user, feed and trending caches", async () => {
    await patch({ trustScoreVisibility: "private" });
    expect(mocks.invalidateUserCache).toHaveBeenCalledWith(42);
    expect(mocks.deleteCachePattern).toHaveBeenCalledWith("feed:*");
    expect(mocks.deleteCachePattern).toHaveBeenCalledWith("trending:*");
    // deleteCachePattern now clears both Redis and the in-process
    // memory cache, so callers no longer duplicate the memory delete.
  });

  it("rejects invalid trust values without writing", async () => {
    for (const body of [
      { trustScoreVisibility: "everyone" },
      { trustScoreVisibility: "following" },
      { trustScoreDisplay: "score_only" },
      { trustScoreDisplay: true },
    ]) {
      const res = await patch(body);
      expect(res.status).toBe(400);
    }
    const reread = (await (await get()).json()) as Record<string, unknown>;
    expect(reread.trustScoreVisibility).toBe("public");
    expect(reread.trustScoreDisplay).toBe("score_level");
  });

  it("requires authentication", async () => {
    const res = await patch({ trustScoreVisibility: "private" }, "Bearer nobody");
    expect(res.status).toBe(401);
  });
});
