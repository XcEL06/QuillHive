import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Slice I: account copy of the Sparks rail hide/unhide preference.
 * Source-level assertions (the DB-backed paths are covered by the
 * settings/privacy suites); these pin the wiring so the pref cannot
 * silently drop out of the schema, migration, route or sanitizer.
 */
const root = join(process.cwd(), "..", "..");
const read = (file: string) => readFileSync(join(root, file), "utf8");

describe("sparks rail hidden account preference", () => {
  it("schema + additive migration 0083 + journal entry agree", () => {
    expect(read("packages/utils/db/src/schema/users.ts"))
      .toContain('sparksRailHidden: boolean("sparks_rail_hidden").notNull().default(false)');
    const migration = read("packages/utils/db/drizzle/0083_sparks_rail_hidden.sql");
    expect(migration).toContain(
      'ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "sparks_rail_hidden" boolean NOT NULL DEFAULT false;',
    );
    const journal = JSON.parse(read("packages/utils/db/drizzle/meta/_journal.json")) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    const entry = journal.entries.find((e) => e.tag === "0083_sparks_rail_hidden");
    expect(entry).toBeDefined();
    expect(entry!.idx).toBeLessThan(journal.entries[journal.entries.length - 1].idx);
  });

  it("PATCH /users/me/settings accepts and persists it via the allowlist", () => {
    expect(read("apps/api/src/features/profiles/profile.routes.ts"))
      .toContain("sparksRailHidden: z.boolean().optional(),");
    expect(read("apps/api/src/features/profiles/profile.controller.ts"))
      .toContain('if (typeof req.body.sparksRailHidden === "boolean") allowed.sparksRailHidden = req.body.sparksRailHidden;');
  });

  it("owner payload keeps it; other viewers never see it", () => {
    const service = read("apps/api/src/features/profiles/profile.service.ts");
    const stripList = service.slice(service.indexOf("if (!isOwner)"));
    expect(stripList).toContain('"sparksRailHidden",');
  });
});
