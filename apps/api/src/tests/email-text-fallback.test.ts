import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {} }));
vi.mock("@workspace/db/schema", () => ({
  blockedEmailAttemptsTable: {},
  emailVerificationTokensTable: {},
  usersTable: {},
}));

import { htmlToText } from "../features/email/email.service";

describe("htmlToText (plain-text email fallback)", () => {
  it("keeps link targets readable", () => {
    expect(htmlToText('<p>Hi</p><p><a href="https://quillhive.pages.dev/library/x">Read it</a></p>'))
      .toBe("Hi\nRead it (https://quillhive.pages.dev/library/x)");
  });
  it("strips styles/tags and decodes entities", () => {
    expect(htmlToText("<style>p{color:red}</style><p>Fish &amp; chips</p>")).toBe("Fish & chips");
  });
  it("does not duplicate a bare URL label", () => {
    expect(htmlToText('<a href="https://example.com">https://example.com</a>')).toBe("https://example.com");
  });
});
