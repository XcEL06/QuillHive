import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BASELINE_THROUGH,
  FIRST_AUTO_MIGRATION,
  SCHEMA_MARKERS,
  planMigrations,
} from "./migrate-plan.mjs";

const journal = JSON.parse(
  fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "../drizzle/meta/_journal.json"),
    "utf8",
  ),
);
const tags = journal.entries.map((e) => e.tag);
const whenOf = (tag) => journal.entries.find((e) => e.tag === tag).when;
const ALL_MARKERS = SCHEMA_MARKERS.map((m) => `${m.table}.${m.column}`);

test("fresh DB: execute everything, baseline nothing", () => {
  const plan = planMigrations({ hasAppSchema: false, appliedCount: 0, lastAppliedWhen: null, journal });
  assert.deepEqual(plan.baseline, []);
  assert.deepEqual(plan.run, tags);
});

test("hand-applied production DB (schema, no records): baseline to 0046, execute 0047 onward", () => {
  const plan = planMigrations({
    hasAppSchema: true,
    appliedCount: 0,
    lastAppliedWhen: null,
    markersFound: ALL_MARKERS,
    journal,
  });
  assert.equal(plan.baseline.at(-1), BASELINE_THROUGH);
  assert.equal(plan.baseline.length, 47); // 0000..0046 recorded, not executed
  assert.equal(plan.run[0], FIRST_AUTO_MIGRATION);
  assert.deepEqual(plan.run, tags.slice(47));
  // 0054 (never hand-applied) is in the execute set, in journal order.
  assert.ok(plan.run.includes("0054_schema_repair_baseline"));
  assert.deepEqual([...plan.baseline, ...plan.run], tags);
});

test("2027-01-01 production failure: records stop at 0001, schema is 0046-era", () => {
  // Exact deploy state: build OK, records present through
  // 0001_add_spark_view_tracking, but messages.delivered_at (0002) and the
  // rest of the 0046-era schema already exist. Must NOT replay 0002.
  const plan = planMigrations({
    hasAppSchema: true,
    appliedCount: 2, // 0000 + 0001 recorded
    lastAppliedWhen: whenOf("0001_add_spark_view_tracking"),
    markersFound: ALL_MARKERS,
    journal,
  });
  assert.equal(plan.baseline[0], "0002_message_receipts"); // missing records only
  assert.equal(plan.baseline.at(-1), BASELINE_THROUGH);
  assert.equal(plan.baseline.length, 45); // 0002..0046, no duplicates of 0000/0001
  assert.equal(plan.run[0], FIRST_AUTO_MIGRATION);
  assert.deepEqual(plan.run, tags.slice(47));
  assert.ok(!plan.run.includes("0002_message_receipts"));
});

test("records through 0046 already: execute 0047 onward, baseline nothing", () => {
  const plan = planMigrations({
    hasAppSchema: true,
    appliedCount: 47,
    lastAppliedWhen: whenOf(BASELINE_THROUGH),
    markersFound: ALL_MARKERS,
    journal,
  });
  assert.deepEqual(plan.baseline, []);
  assert.deepEqual(plan.run, tags.slice(47));
});

test("partial manual 0047+ recorded: resume after last record, no re-run", () => {
  const plan = planMigrations({
    hasAppSchema: true,
    appliedCount: 54,
    lastAppliedWhen: whenOf("0053_spark_background"),
    markersFound: ALL_MARKERS,
    journal,
  });
  assert.deepEqual(plan.baseline, []);
  assert.equal(plan.run[0], "0054_schema_repair_baseline");
});

test("fully migrated DB: nothing executes (exactly-once on re-deploy)", () => {
  const plan = planMigrations({
    hasAppSchema: true,
    appliedCount: journal.entries.length,
    lastAppliedWhen: journal.entries.at(-1).when,
    markersFound: ALL_MARKERS,
    journal,
  });
  assert.deepEqual(plan.baseline, []);
  assert.deepEqual(plan.run, []);
});

test("genuinely partial DB at 0001 (no later schema): replay from 0002, skip nothing", () => {
  const plan = planMigrations({
    hasAppSchema: true,
    appliedCount: 2,
    lastAppliedWhen: whenOf("0001_add_spark_view_tracking"),
    markersFound: [],
    journal,
  });
  assert.deepEqual(plan.baseline, []);
  assert.equal(plan.run[0], "0002_message_receipts");
  assert.deepEqual(plan.run, tags.slice(2));
});

test("inconsistent DB (some markers, not 0046-era): fail safe, change nothing", () => {
  assert.throws(
    () =>
      planMigrations({
        hasAppSchema: true,
        appliedCount: 2,
        lastAppliedWhen: whenOf("0001_add_spark_view_tracking"),
        markersFound: ["messages.delivered_at", "messages.seen_at"], // post-0002 only
        journal,
      }),
    /inconsistent and cannot be planned safely/,
  );
});

test("app schema with no records and no markers: fail safe instead of replaying CREATE TABLE", () => {
  assert.throws(
    () =>
      planMigrations({
        hasAppSchema: true,
        appliedCount: 0,
        lastAppliedWhen: null,
        markersFound: [],
        journal,
      }),
    /inconsistent and cannot be planned safely/,
  );
});

test("minimum marker proof (3 incl. one late) still baselines", () => {
  const plan = planMigrations({
    hasAppSchema: true,
    appliedCount: 2,
    lastAppliedWhen: whenOf("0001_add_spark_view_tracking"),
    markersFound: ["messages.delivered_at", "messages.seen_at", "users.banned_until"],
    journal,
  });
  assert.equal(plan.baseline.at(-1), BASELINE_THROUGH);
  assert.equal(plan.run[0], FIRST_AUTO_MIGRATION);
});
