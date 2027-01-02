import assert from "node:assert/strict";
import test from "node:test";
import { acquireAdvisoryLock, migrateTimeouts, parseTimeoutMs } from "./migrate-timeouts.mjs";

test("timeout parsing falls back and clamps", () => {
  assert.equal(parseTimeoutMs(undefined, 15000), 15000);
  assert.equal(parseTimeoutMs("nope", 15000), 15000);
  assert.equal(parseTimeoutMs("-5", 15000), 15000);
  assert.equal(parseTimeoutMs("10", 15000), 1000);
  assert.equal(parseTimeoutMs("99999999", 15000), 900000);
  assert.equal(parseTimeoutMs("45000", 15000), 45000);
});

test("defaults are finite", () => {
  const t = migrateTimeouts({});
  for (const v of Object.values(t)) assert.ok(Number.isFinite(v) && v > 0);
});

test("advisory lock retries then succeeds", async () => {
  let calls = 0;
  const client = { query: async () => ({ rows: [{ locked: ++calls >= 3 }] }) };
  const attempts = await acquireAdvisoryLock(client, { waitMs: 10000, retryMs: 1, log: () => {} });
  assert.equal(attempts, 3);
});

test("advisory lock times out with a named error, never hangs", async () => {
  const client = { query: async () => ({ rows: [{ locked: false }] }) };
  let t = 0;
  await assert.rejects(
    acquireAdvisoryLock(client, {
      waitMs: 5000, retryMs: 1, log: () => {},
      now: () => (t += 3000), sleep: async () => {},
    }),
    /advisory lock/,
  );
});
