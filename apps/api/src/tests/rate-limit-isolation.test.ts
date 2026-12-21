import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/redis", () => ({ getRedis: () => null }));

import { rateLimit } from "../middleware/rateLimit";

function fakeReq(ip: string) {
  return { method: "POST", path: "/api/auth/2fa/enable", ip, headers: {}, socket: { remoteAddress: ip } } as any;
}
function fakeRes() {
  const res: any = { statusCode: 200, headers: {} as Record<string, string> };
  res.setHeader = (k: string, v: string) => { res.headers[k] = v; };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = () => res;
  return res;
}

describe("rate limiter bucket isolation", () => {
  it("strict limiter does not trip from global limiter traffic", async () => {
    process.env.NODE_ENV = "production";
    const global = rateLimit({ windowMs: 60_000, max: 300 });
    const strict = rateLimit({ windowMs: 60_000, max: 10 });
    const ip = "203.0.113.7";
    let nextCalls = 0;
    const next = () => { nextCalls++; };

    // Simulate normal browsing: 50 global requests.
    for (let i = 0; i < 50; i++) await global(fakeReq(ip), fakeRes(), next);
    // First strict request (e.g. 2FA enable / change-password) must pass.
    const res = fakeRes();
    let strictNext = false;
    await strict(fakeReq(ip), res, () => { strictNext = true; });
    expect(strictNext).toBe(true);
    expect(res.statusCode).toBe(200);
  });
});
