import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MESSAGE_EDIT_WINDOW_ERROR,
  MESSAGE_EDIT_WINDOW_MS,
  isWithinMessageEditWindow,
} from "../features/messaging/messaging.logic";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

// Emmanuel 2027-01-01: edit only within 15 minutes, server-enforced.
describe("15-minute message edit window", () => {
  const created = new Date("2027-01-01T10:00:00.000Z");

  it("is exactly 15 minutes", () => {
    expect(MESSAGE_EDIT_WINDOW_MS).toBe(15 * 60_000);
  });

  it("allows edits inside the window, including the exact boundary", () => {
    expect(isWithinMessageEditWindow(created, created.getTime())).toBe(true);
    expect(isWithinMessageEditWindow(created, created.getTime() + 14 * 60_000 + 59_999)).toBe(true);
    expect(isWithinMessageEditWindow(created, created.getTime() + MESSAGE_EDIT_WINDOW_MS)).toBe(true);
  });

  it("rejects edits after the window", () => {
    expect(isWithinMessageEditWindow(created, created.getTime() + MESSAGE_EDIT_WINDOW_MS + 1)).toBe(false);
    expect(isWithinMessageEditWindow(created, created.getTime() + 60 * 60_000)).toBe(false);
    expect(isWithinMessageEditWindow(created.toISOString(), created.getTime() + 16 * 60_000)).toBe(false);
  });

  it("rejects unparseable timestamps instead of allowing the edit", () => {
    expect(isWithinMessageEditWindow("not-a-date", created.getTime())).toBe(false);
  });

  it("is enforced in the edit service, atomically in the UPDATE", () => {
    const service = read("src/features/messaging/messaging.service.ts");
    const edit = service.slice(
      service.indexOf("export async function editMessage"),
      service.indexOf("export async function deleteMessage"),
    );
    expect(edit).toContain("isWithinMessageEditWindow(message.createdAt, now)");
    expect(edit).toContain('throw new Error("EditWindowExpired")');
    // Cutoff repeated in the UPDATE so racing the boundary cannot pass.
    expect(edit).toContain("gte(messagesTable.createdAt, new Date(now - MESSAGE_EDIT_WINDOW_MS))");
    // Edited marker still stamped on a successful edit.
    expect(edit).toContain("editedAt: new Date(now)");
    // Delete carries no edit window.
    const del = service.slice(service.indexOf("export async function deleteMessage"));
    expect(del.slice(0, del.indexOf("toggleMessageReaction"))).not.toContain("EditWindowExpired");
  });

  it("returns 403 with a clear human error after the window", () => {
    expect(MESSAGE_EDIT_WINDOW_ERROR).toBe(
      "Messages can only be edited within 15 minutes of sending.",
    );
    const controller = read("src/features/messaging/messaging.controller.ts");
    expect(controller).toContain(
      'if (error?.message === "EditWindowExpired") return res.status(403).json({ error: MESSAGE_EDIT_WINDOW_ERROR });',
    );
  });
});
