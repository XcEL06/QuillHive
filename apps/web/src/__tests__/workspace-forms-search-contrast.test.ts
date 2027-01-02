import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("Workspace forms breathing room (Emmanuel 2027-01-02)", () => {
  it("forms use roomy sections and stack fields on phones", () => {
    const post = read("src/pages/workspace/PostJobDialog.tsx");
    expect(post).not.toContain("grid grid-cols-4");
    expect(post).toContain("grid-cols-1 gap-4 sm:grid-cols-2");
    expect(post).toMatch(/space-y-[56]/);

    for (const file of ["CollaboratePanel.tsx", "RoomsPanel.tsx", "ServicesPanel.tsx", "TalentPanel.tsx"]) {
      const src = read(`src/pages/workspace/${file}`);
      expect(src, file).toContain("p-5 sm:p-6");
      expect(src, file).toMatch(/space-y-[56]/);
    }
    expect(read("src/pages/workspace/ServicesPanel.tsx")).not.toContain("grid-cols-2 gap-2 sm:grid-cols-4");
    expect(read("src/pages/workspace/Workspace.tsx")).toContain("px-4 py-5");
  });
});

describe("search typing stays visible (Emmanuel 2027-01-02)", () => {
  it("theme, text, caret, placeholder and autofill colours are explicit", () => {
    const css = read("src/index.css");
    expect(css).toContain("color-scheme: light");
    expect(css).toContain("color-scheme: dark");
    expect(css).toContain("caret-color: hsl(var(--primary))");
    expect(css).toContain("input::placeholder");
    expect(css).toContain("-webkit-autofill");
    expect(css).toContain("-webkit-text-fill-color: hsl(var(--foreground))");
    for (const file of ["src/components/ui/input.tsx", "src/components/ui/textarea.tsx"]) {
      const src = read(file);
      expect(src, file).toContain("text-foreground");
      expect(src, file).toContain("caret-primary");
      expect(src, file).not.toContain("bg-transparent px-3");
    }
  });
});
