import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BASELINE_THROUGH, FIRST_AUTO_MIGRATION, planMigrations } from "./migrate-plan.mjs";

const journal = JSON.parse(
  fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "../drizzle/meta/_journal.json"),
    "utf8",
  ),
);
const tags = journal.entries.map((e) => e.tag);

test("hand-applied production DB (schema, no records): baseline to 0046, execute 0047 onward", () => {
  const plan = planMigrations({ hasAppSchema: true, appliedCount: 0, lastAppliedWhen: null, journal });
  assert.equal(plan.baseline.at(-1), BASELINE_THROUGH);
  assert.equal(plan.baseline.length, 47); // 0000..0046 recorded, not executed
  assert.equal(plan.run[0], FIRST_AUTO_MIGRATION);
  assert.deepEqual(plan.run, tags.slice(47));
  // 0054 (never hand-applied) is in the execute set, in journal order.
  assert.ok(plan.run.includes("0054_schema_repair_baseline"));
  assert.deepEqual([...plan.baseline, ...plan.run], tags);
});

test("fresh DB: execute everything, baseline nothing", () => {
  const plan = planMigrations({ hasAppSchema: false, appliedCount: 0, lastAppliedWhen: null, journal });
  assert.deepEqual(plan.baseline, []);
  assert.deepEqual(plan.run, tags);
});

test("already migrated DB: execute only newer entries", () => {
  const last = journal.entries.at(-2); // everything except the newest applied
  const plan = planMigrations({
    hasAppSchema: true,
    appliedCount: journal.entries.length - 1,
    lastAppliedWhen: last.when,
    journal,
  });
  assert.deepEqual(plan.baseline, []);
  assert.deepEqual(plan.run, [tags.at(-1)]);
});

test("fully migrated DB: nothing executes (exactly-once on re-deploy)", () => {
  const plan = planMigrations({
    hasAppSchema: true,
    appliedCount: journal.entries.length,
    lastAppliedWhen: journal.entries.at(-1).when,
    journal,
  });
  assert.deepEqual(plan.run, []);
});

test("partially recorded DB past 0047 resumes after the last record", () => {
  const at0053 = journal.entries.find((e) => e.tag === "0053_spark_background");
  const plan = planMigrations({
    hasAppSchema: true,
    appliedCount: 54,
    lastAppliedWhen: at0053.when,
    journal,
  });
  assert.equal(plan.run[0], "0054_schema_repair_baseline");
});
