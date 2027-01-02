import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Emmanuel: no statement about a super admin anywhere on the platform.
// The internal role code stays, but visible copy says Admin or
// QuillHive team. This scans locale values (keys are internal) and
// the English fallback strings in web source.
const BANNED = /super[ _-]?admin|superadminist|super[ _-]?user|superuser|المسؤول الأعلى|المشرفون الفائقون|मुख्य प्रशासक|सुपर|スーパー管理|スーパーユーザー|최고 관리자|슈퍼|超级管理员|超级用户/i;

function localeValues(dir: string): string[] {
  const values: string[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const walk = (node: unknown) => {
      if (typeof node === "string") values.push(node);
      else if (node && typeof node === "object") Object.values(node).forEach(walk);
    };
    walk(JSON.parse(readFileSync(join(dir, name), "utf8")));
  }
  return values;
}

describe("no super admin wording in visible copy", () => {
  it("locale values in every language are clean", () => {
    const values = localeValues(join(process.cwd(), "public", "locales"));
    expect(values.filter((value) => BANNED.test(value))).toEqual([]);
  });

  it("web fallback strings are clean", () => {
    const srcDir = join(process.cwd(), "src");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "__tests__") walk(path);
        } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.includes(".test.")) {
          for (const line of readFileSync(path, "utf8").split("\n")) {
            if (line.trimStart().startsWith("//") || line.trimStart().startsWith("*")) continue;
            // Quoted prose only: internal identifiers like super_admin
            // role checks are code, not statements to users.
            for (const quoted of line.matchAll(/"([^"]*)"|'([^']*)'/g)) {
              const text = quoted[1] ?? quoted[2] ?? "";
              if (/\s/.test(text) && BANNED.test(text)) offenders.push(`${path}: ${text}`);
            }
          }
        }
      }
    };
    walk(srcDir);
    expect(offenders).toEqual([]);
  });
});
