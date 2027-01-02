import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MESSAGE_BUBBLE_CLASS,
  MESSAGE_EDIT_WINDOW_MS,
  MESSAGE_GROUPED_GAP_CLASS,
  MESSAGE_NEW_GROUP_GAP_CLASS,
  MESSAGE_ROW_CLASS,
  canEditMessage,
  isGroupedWithPrevious,
} from "@/pages/messages/messageBubble";
import { copyTextToClipboard } from "@/lib/api";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const page = read("src/pages/messages/Messages.tsx");

// Emmanuel 2027-01-01: compact LinkedIn/Facebook-style bubbles, easy
// copy (long-press / context menu / visible menu), edit within 15 min.
describe("compact message bubbles", () => {
  it("uses small padding, 13px/18px mobile text and selectable text", () => {
    expect(MESSAGE_BUBBLE_CLASS).toContain("px-2.5 py-1.5");
    expect(MESSAGE_BUBBLE_CLASS).toContain("text-[13px] leading-[18px]");
    expect(MESSAGE_BUBBLE_CLASS).toContain("select-text");
    expect(MESSAGE_BUBBLE_CLASS).not.toContain("select-none");
    expect(page).toContain("MESSAGE_BUBBLE_CLASS");
  });

  it("caps bubble width so a 360px phone fits with room to spare", () => {
    expect(MESSAGE_ROW_CLASS).toContain("max-w-[88%]");
    // 88% of the 360px viewport minus page padding still leaves the
    // avatar + menu button their space; no fixed min-width on bubbles.
    expect(MESSAGE_BUBBLE_CLASS).toContain("min-w-0");
    expect(MESSAGE_BUBBLE_CLASS).not.toMatch(/min-w-[1-9]/);
    expect(page).not.toContain("min-w-48");
  });

  it("groups consecutive same-sender messages with tighter gaps", () => {
    const base = { senderId: 7, createdAt: "2027-01-01T10:00:00.000Z" };
    expect(isGroupedWithPrevious(base, { senderId: 7, createdAt: "2027-01-01T10:02:00.000Z" })).toBe(true);
    expect(isGroupedWithPrevious(base, { senderId: 8, createdAt: "2027-01-01T10:01:00.000Z" })).toBe(false);
    expect(isGroupedWithPrevious(base, { senderId: 7, createdAt: "2027-01-01T10:20:00.000Z" })).toBe(false);
    expect(isGroupedWithPrevious(undefined, base)).toBe(false);
    expect(MESSAGE_GROUPED_GAP_CLASS).toBe("mt-[3px]");
    expect(MESSAGE_NEW_GROUP_GAP_CLASS).toBe("mt-2.5");
    expect(page).toContain("grouped ? MESSAGE_GROUPED_GAP_CLASS : MESSAGE_NEW_GROUP_GAP_CLASS");
    // The old tall rhythm is gone: no gap-3 stack, no always-on action row.
    expect(page).not.toContain("flex-col justify-end gap-3");
  });

  it("keeps attachments, reactions and the edited marker readable", () => {
    // Attachment links still render inside the bubble content.
    expect(page).toContain("renderMessageContent(msg.content)");
    expect(page).toContain("AuthenticatedFileLink");
    // Reactions + edited live in the single compact meta row, and an
    // edited/reacted message always shows that row even mid-group.
    expect(page).toContain("reactionCount > 0");
    expect(page).toContain("{msg.editedAt && !msg.deletedAt && <span>edited</span>}");
    expect(page).toContain("|| reactionCount > 0 || showSeenLabel");
  });
});

describe("easy copy", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("copies via the clipboard API when available", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await copyTextToClipboard("hello hive");
    expect(writeText).toHaveBeenCalledWith("hello hive");
  });

  it("falls back to a textarea copy when the clipboard API fails", async () => {
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    const textarea = {
      value: "",
      style: {} as Record<string, string>,
      setAttribute: vi.fn(),
      select: vi.fn(),
      remove: vi.fn(),
    };
    const execCommand = vi.fn().mockReturnValue(true);
    vi.stubGlobal("document", {
      createElement: vi.fn().mockReturnValue(textarea),
      body: { appendChild: vi.fn() },
      execCommand,
    });
    await copyTextToClipboard("fallback text");
    expect(textarea.value).toBe("fallback text");
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(textarea.remove).toHaveBeenCalled();
  });

  it("offers Copy from a visible menu, long-press and context menu, with a toast", () => {
    expect(page).toContain('aria-label={t("messages.messageActions", "Message actions")}');
    expect(page).toContain("<MoreHorizontal");
    expect(page).toContain("onContextMenu=");
    expect(page).toContain("onTouchStart={() => startLongPress(msg)}");
    expect(page).toContain("setTimeout(() => setOpenMenuId(msg.id), 500)");
    expect(page).toContain("onClick={() => void copyMessage(msg)}");
    expect(page).toContain("copyTextToClipboard(msg.content)");
    expect(page).toContain('toast({ title: t("messages.messageCopied", "Message copied") })');
    expect(page).toContain("Select the message text to copy it manually.");
  });
});

describe("15-minute edit window in the UI", () => {
  const created = "2027-01-01T10:00:00.000Z";
  const t0 = new Date(created).getTime();

  it("matches the server window and its inclusive boundary", () => {
    expect(MESSAGE_EDIT_WINDOW_MS).toBe(15 * 60_000);
    expect(canEditMessage(created, t0 + 14 * 60_000)).toBe(true);
    expect(canEditMessage(created, t0 + MESSAGE_EDIT_WINDOW_MS)).toBe(true);
    expect(canEditMessage(created, t0 + MESSAGE_EDIT_WINDOW_MS + 1)).toBe(false);
    expect(canEditMessage("not-a-date", t0)).toBe(false);
  });

  it("hides Edit after the window, checked live on a ticking clock", () => {
    expect(page).toContain("canEditMessage(msg.createdAt, nowMs)");
    expect(page).toContain("setInterval(() => setNowMs(Date.now()), 30_000)");
    expect(page).toContain("{editable && (");
    // Server rejection (raced the boundary) surfaces its human error
    // and closes the editor.
    expect(page).toContain("message.includes('15 minutes')");
  });
});

// Emmanuel 2027-01-01 item 10: no payment/USD UI inside Messages,
// plain messaging only. Backend proposal endpoints are left in place.
describe("no payment UI in Messages", () => {
  it("has no payment proposal entry, amounts, currency or display", () => {
    expect(page).not.toMatch(/payment/i);
    expect(page).not.toMatch(/proposal/i);
    expect(page).not.toMatch(/currency/i);
    expect(page).not.toContain("USD");
    expect(page).not.toContain("payment-proposals");
    // Plain messaging remains: thread, composer, send.
    expect(page).toContain("handleSend");
    expect(page).toContain("messages.typePlaceholder");
  });
});
