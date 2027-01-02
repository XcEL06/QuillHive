import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  COLLABORATION_MESSAGE_MAX,
  collaborationSendError,
  validateCollaborationDraft,
} from "@/pages/workspace/CollaboratePanel";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("send collaboration from Workspace Collaborate", () => {
  it("validates recipient and message before sending", () => {
    expect(validateCollaborationDraft(null, "hello")).toContain("Choose who");
    expect(validateCollaborationDraft(0, "hello")).toContain("Choose who");
    expect(validateCollaborationDraft(7, "   ")).toContain("Write a short message");
    expect(validateCollaborationDraft(7, "x".repeat(COLLABORATION_MESSAGE_MAX + 1)))
      .toContain("2,000 characters or fewer");
    expect(validateCollaborationDraft(7, "  Let us make a series together.  ")).toBeNull();
  });

  it("turns failures into human errors, never status codes or raw Forbidden", () => {
    expect(collaborationSendError(403, { error: "Forbidden" })).toContain("cannot send");
    expect(collaborationSendError(401, { error: "Unauthorized" })).toContain("session has expired");
    expect(collaborationSendError(404, { error: "User not found" })).toBe("User not found");
    expect(collaborationSendError(429, null)).toContain("Wait a minute");
    expect(collaborationSendError(500, null)).not.toMatch(/\b500\b/);
    expect(collaborationSendError(0, null)).toContain("Check your connection");
  });

  it("panel has recipient search, message, submit and sent-list refresh", () => {
    const panel = read("src/pages/workspace/CollaboratePanel.tsx");
    expect(panel).toContain("Send a collaboration request");
    expect(panel).toContain("/api/users/search?q=");
    expect(panel).toContain('id="collab-recipient-search"');
    expect(panel).toContain('id="collab-message"');
    expect(panel).toContain('apiFetch("/api/collaboration/request"');
    expect(panel).toContain("receiverId: selected!.id");
    // Success refreshes the sent list and lands the user on it.
    expect(panel).toContain('apiFetch("/api/collaboration/requests/sent")');
    expect(panel).toContain('setActiveTab("sent-collab")');
    // Duplicate pending requests are explained, not silently resent.
    expect(panel).toContain("pendingReceiverIds");
    expect(panel).toContain("already have a pending request");
    // Mobile touch targets on the form and accept/decline actions.
    expect(panel).toContain("min-h-11 w-full gap-1.5 sm:w-auto");
    expect(panel).not.toContain('className="h-7 text-xs');
    // Accepted collaborations lead into the room.
    expect(panel).toContain("Open room");
    expect(panel).toContain("/workspace?tab=rooms");
  });

  it("rooms panel respects server limits and pages older messages", () => {
    const rooms = read("src/pages/workspace/RoomsPanel.tsx");
    expect(rooms).toContain("maxLength={2000}");
    expect(rooms).not.toContain("maxLength={4000}");
    expect(rooms).toContain("maxLength={200}");
    expect(rooms).toContain("Load older messages");
    expect(rooms).toContain("messages?before=");
    expect(rooms).toContain("room-task-assignee");
    expect(rooms).toContain("assigneeId: Number(taskAssigneeId)");
  });
});
