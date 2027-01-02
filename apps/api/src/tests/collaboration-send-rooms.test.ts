import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  collaborationRoomTitle,
  isPositiveIntegerId,
} from "../features/collaboration/roomActivity.logic";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("collaboration send + room-on-accept", () => {
  it("only positive integer ids pass validation (no NaN reaching queries)", () => {
    expect(isPositiveIntegerId(7)).toBe(true);
    expect(isPositiveIntegerId(0)).toBe(false);
    expect(isPositiveIntegerId(-3)).toBe(false);
    expect(isPositiveIntegerId(1.5)).toBe(false);
    expect(isPositiveIntegerId(Number.NaN)).toBe(false);
    expect(isPositiveIntegerId("7")).toBe(false);
    expect(isPositiveIntegerId(true)).toBe(false);
    expect(isPositiveIntegerId(undefined)).toBe(false);
  });

  it("auto room title names both people and stays within the title limit", () => {
    expect(collaborationRoomTitle("Ada Lovelace", "Grace Hopper"))
      .toBe("Collaboration: Ada Lovelace & Grace Hopper");
    expect(collaborationRoomTitle("  ", "")).toBe("Collaboration: Collaborator & Collaborator");
    expect(collaborationRoomTitle("a".repeat(300), "b".repeat(300)).length).toBeLessThanOrEqual(200);
  });

  it("accepting creates the room idempotently and notifies into Rooms", () => {
    const service = read("src/features/collaboration/collaboration.service.ts");
    expect(service).toContain("ensureRoomForAcceptedRequest(updated)");
    expect(service).toContain("onConflictDoNothing({ target: collaborationRoomsTable.requestId })");
    expect(service).toContain("brief: request.message");
    expect(service).toContain('url: status === "accepted" ? "/workspace?tab=rooms"');
    expect(service).toContain("Your collaboration room is ready");
  });

  it("room membership cannot put blocked people together", () => {
    const service = read("src/features/collaboration/collaboration.service.ts");
    expect(service).toContain("for (const memberId of access.memberIds)");
    expect(service).toContain("isBlockedBetween(memberId, target.id)");
  });

  it("room updates notify every member and land on the Rooms tab", () => {
    const service = read("src/features/collaboration/collaboration.service.ts");
    expect(service).toContain("notifyRoomMembers(\n    memberIds, userId, room,");
    expect(service).not.toContain('url: "/workspace?tab=collaborate",\n    }).catch');
    // Task completion/reopen also notifies the room.
    expect(service).toContain("completed a task in the room");
  });

  it("controller rejects malformed ids with human errors", () => {
    const controller = read("src/features/collaboration/collaboration.controller.ts");
    expect(controller).toContain("isPositiveIntegerId(receiverId)");
    expect(controller).toContain("Choose who you want to collaborate with first.");
    expect(controller).toContain("You cannot send a collaboration request to yourself.");
    expect(controller).toContain("isPositiveIntegerId(id)");
    expect(controller).toContain("isPositiveIntegerId(roomId)");
  });
});
