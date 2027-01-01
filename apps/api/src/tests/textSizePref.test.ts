import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Account copy of the Settings text-size preference. Source-level
 * assertions (mirroring sparksRailPref.test.ts); these pin the wiring
 * so the pref cannot silently drop out of the schema, migration,
 * route, allowlist or sanitizer.
 */
const root = join(process.cwd(), "..", "..");
const read = (file: string) => readFileSync(join(root, file), "utf8");

describe("text size account preference", () => {
  it("schema + additive migration 0086 + journal entry agree", () => {
    expect(read("packages/utils/db/src/schema/users.ts"))
      .toContain('textSize: text("text_size").notNull().default("default")');
    const migration = read("packages/utils/db/drizzle/0086_text_size.sql");
    expect(migration).toContain(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "text_size" text NOT NULL DEFAULT 'default';`,
    );
    const journal = JSON.parse(read("packages/utils/db/drizzle/meta/_journal.json")) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    const entry = journal.entries.find((e) => e.tag === "0086_text_size");
    expect(entry).toBeDefined();
    expect(entry!.idx).toBe(journal.entries[journal.entries.length - 1].idx);
  });

  it("PATCH /users/me/settings validates the enum and persists via the allowlist", () => {
    expect(read("apps/api/src/features/profiles/profile.routes.ts"))
      .toContain('textSize: z.enum(["small", "default", "large", "extra-large"]).optional(),');
    expect(read("apps/api/src/features/profiles/profile.controller.ts"))
      .toContain('if (["small", "default", "large", "extra-large"].includes(req.body.textSize)) allowed.textSize = req.body.textSize;');
  });

  it("owner payload keeps it; other viewers never see it", () => {
    const service = read("apps/api/src/features/profiles/profile.service.ts");
    const stripList = service.slice(service.indexOf("if (!isOwner)"));
    expect(stripList).toContain('"textSize",');
  });
});
