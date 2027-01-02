import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Emmanuel rule: no em dashes anywhere in the project (UI copy, locales,
// docs, code comments or strings). Use a comma, colon or hyphen instead.
describe("no em dashes in the project", () => {
  it("tracked and new files contain zero em dash characters", () => {
    const root = join(process.cwd(), "..", "..");
    const listed = execSync(
      "git ls-files && git ls-files --others --exclude-standard",
      { cwd: root, encoding: "utf8" },
    )
      .split("\n")
      .filter(Boolean);
    const offenders: string[] = [];
    for (const file of listed) {
      if (file.endsWith("no-em-dash.test.ts")) continue;
      let text: string;
      try {
        text = readFileSync(join(root, file), "utf8");
      } catch {
        continue;
      }
      if (text.includes("\u2014")) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  }, 60_000);
});
