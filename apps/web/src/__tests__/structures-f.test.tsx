import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  asEntryList,
  isLibraryAdmin,
  libraryEntryStatus,
} from "@/pages/library/LibraryPanels";
import { asSeriesList, seriesAuthor } from "@/pages/series/SeriesDiscovery";
import {
  asInviteList,
  inviteChainId,
  isChainAdmin,
} from "@/components/chains/ChainModeration";
import { asRoomList, roomMembers } from "@/pages/workspace/RoomsPanel";
import { asJobOptions } from "@/pages/workspace/InviteToJob";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("library approval status (slice F)", () => {
  it("reads every status shape the backend may send", () => {
    expect(libraryEntryStatus({ status: "pending" })).toBe("pending");
    expect(libraryEntryStatus({ approvalStatus: "pending_approval" })).toBe("pending");
    expect(libraryEntryStatus({ moderationStatus: "under_review" })).toBe("pending");
    expect(libraryEntryStatus({ status: "approved" })).toBe("approved");
    expect(libraryEntryStatus({ status: "rejected" })).toBe("rejected");
    expect(libraryEntryStatus({ moderationStatus: "hidden" })).toBe("hidden");
    expect(libraryEntryStatus({ moderationStatus: "pending" })).toBe("pending");
    // Legacy boolean: unapproved means awaiting review, never "live".
    expect(libraryEntryStatus({ isApproved: false })).toBe("pending");
    expect(libraryEntryStatus({ isApproved: true })).toBe("approved");
    expect(libraryEntryStatus({})).toBe("unknown");
    expect(libraryEntryStatus(null)).toBe("unknown");
  });

  it("normalises list payloads and gates the queue to admins", () => {
    expect(asEntryList([{ id: 1 }], ["entries"])).toHaveLength(1);
    expect(asEntryList({ queue: [{ id: 2 }] }, ["entries", "queue"])).toHaveLength(1);
    expect(asEntryList({ saves: [{ entryId: 3 }] }, ["saves"])).toHaveLength(1);
    expect(asEntryList(null, ["entries"])).toEqual([]);
    expect(isLibraryAdmin("admin")).toBe(true);
    expect(isLibraryAdmin("super_admin")).toBe(true);
    expect(isLibraryAdmin("user")).toBe(false);
    expect(isLibraryAdmin(undefined)).toBe(false);
  });

  it("submit flow is honest about pending approval", () => {
    const add = read("src/pages/library/AddToLibrary.tsx");
    expect(add).toContain("pending approval");
    expect(add).toContain("Submit for review");
    expect(add).toContain("/library?tab=mine");
    expect(add).not.toContain("Entry added to the Library!");
    expect(add).not.toContain("Publish to Library");
  });

  it("library page exposes saves, my entries and the admin queue with a pending badge", () => {
    const library = read("src/pages/library/Library.tsx");
    expect(library).toContain("MyLibrarySaves");
    expect(library).toContain("MyLibraryEntries");
    expect(library).toContain("LibraryAdminQueue");
    expect(library).toContain("pendingCount");
    const panels = read("src/pages/library/LibraryPanels.tsx");
    expect(panels).toContain("/api/library/my/saved");
    expect(panels).toContain("/api/library/my/entries");
    expect(panels).toContain("/api/library/admin/queue");
    expect(panels).toContain("/approve");
    expect(panels).toContain("/reject");
    // Existing moderation endpoint remains the fallback.
    expect(panels).toContain("/admin");
    expect(panels).toContain("/report");
  });
});

describe("series discovery (slice F)", () => {
  it("normalises discovery payloads and author shapes", () => {
    expect(asSeriesList([{ id: 1, title: "A" }])).toHaveLength(1);
    expect(asSeriesList({ series: [{ id: 2, title: "B" }] })).toHaveLength(1);
    expect(asSeriesList({ items: [] })).toEqual([]);
    expect(asSeriesList(undefined)).toEqual([]);
    expect(seriesAuthor({ id: 1, title: "A", author: { id: 9, username: "ada" } }))
      .toMatchObject({ id: 9, username: "ada" });
    expect(seriesAuthor({ id: 1, title: "A", authorId: 7, authorUsername: "bo" }))
      .toMatchObject({ id: 7, username: "bo" });
  });

  it("is reachable from the series page with follow + new-part copy", () => {
    const series = read("src/pages/series/Series.tsx");
    expect(series).toContain("<SeriesDiscovery />");
    expect(series).toContain("aria-pressed={!!selectedSeries.isFollowing}");
    const discovery = read("src/pages/series/SeriesDiscovery.tsx");
    expect(discovery).toContain("/api/series/discover");
    expect(discovery).toContain("/follow");
    expect(discovery).toContain("notified when a new part is published");
    expect(discovery).toContain("AiBadge");
  });
});

describe("chains moderation + private invites (slice F)", () => {
  it("normalises invite payloads", () => {
    expect(asInviteList({ invites: [{ id: 1, chainId: 5 }] })).toHaveLength(1);
    // Landed shape: /chains/mine invited[] with id = chainId.
    const invited = asInviteList({ invited: [{ id: 8, title: "Secret", isPublic: false, inviteStatus: "invited" }] });
    expect(invited).toHaveLength(1);
    expect(inviteChainId(invited[0])).toBe(8);
    expect(invited[0].status).toBe("invited");
    expect(asInviteList([{ inviteId: 2, chain: { id: 6 } }])).toHaveLength(1);
    expect(asInviteList(null)).toEqual([]);
    expect(inviteChainId({ chainId: 5 })).toBe(5);
    expect(inviteChainId({ chain: { id: 6 } })).toBe(6);
    expect(inviteChainId({})).toBeNull();
    expect(isChainAdmin("super_admin")).toBe(true);
    expect(isChainAdmin("user")).toBe(false);
  });

  it("chain view has report, admin hide/delete and the private invite gate", () => {
    const view = read("src/pages/chains/ChainView.tsx");
    expect(view).toContain("ReportChainButton");
    expect(view).toContain("AdminChainControls");
    expect(view).toContain("PrivateChainInviteGate");
    const discover = read("src/pages/chains/ChainDiscover.tsx");
    expect(discover).toContain("ChainInvitesPanel");
    const moderation = read("src/components/chains/ChainModeration.tsx");
    expect(moderation).toContain("/report");
    expect(moderation).toContain("/hide");
    expect(moderation).toContain("/api/chains/invites/mine");
    expect(moderation).toContain("/accept");
  });

  it("chain pages parse JSON instead of reading fields off a Response", () => {
    for (const file of [
      "src/pages/chains/ChainView.tsx",
      "src/pages/chains/ChainDiscover.tsx",
      "src/pages/chains/ChainMine.tsx",
      "src/pages/chains/ChainAnalytics.tsx",
    ]) {
      const source = read(file);
      expect(source, file).toContain(".json()");
      expect(source, file).not.toContain("as unknown) as Promise");
    }
  });
});

describe("collaboration rooms + invite-to-job (slice F)", () => {
  it("normalises rooms and derives members defensively", () => {
    expect(asRoomList([{ id: 1, title: "R" }])).toHaveLength(1);
    expect(asRoomList({ rooms: [{ id: 2, title: "S" }] })).toHaveLength(1);
    expect(asRoomList(null)).toEqual([]);
    const members = roomMembers({
      id: 1,
      title: "R",
      members: [{ user: { id: 3, username: "ada" } }],
      request: {
        id: 9,
        sender: { id: 3, username: "ada" },
        receiver: { id: 4, username: "bo", isAi: true },
      },
    });
    expect(members.map((m) => m.username)).toEqual(["ada", "bo"]);
    expect(roomMembers({ id: 2, title: "Empty" })).toEqual([]);
  });

  it("normalises invite job options", () => {
    expect(asJobOptions({ jobs: [{ id: 1, title: "A" }, { id: "x" }] }))
      .toEqual([{ id: 1, title: "A", isActive: undefined }]);
    expect(asJobOptions(null)).toEqual([]);
  });

  it("rooms are reachable from Workspace and Collaborate", () => {
    const workspace = read("src/pages/workspace/Workspace.tsx");
    expect(workspace).toContain('value="rooms"');
    expect(workspace).toContain("<RoomsPanel />");
    const collaborate = read("src/pages/workspace/CollaboratePanel.tsx");
    expect(collaborate).toContain("/workspace?tab=rooms");
    const rooms = read("src/pages/workspace/RoomsPanel.tsx");
    expect(rooms).toContain("/api/collaboration/rooms");
    expect(rooms).toContain("/messages");
    expect(rooms).toContain("/tasks");
    expect(rooms).toContain("/members");
  });

  it("invite-to-job is wired from candidate and job views", () => {
    expect(read("src/pages/workspace/TalentPanel.tsx")).toContain("InviteCandidateToJobButton");
    expect(read("src/pages/workspace/OpportunityDetail.tsx")).toContain("InviteToThisJobButton");
    expect(read("src/pages/workspace/JobsPanel.tsx")).toContain("InviteToThisJobButton");
    const invite = read("src/pages/workspace/InviteToJob.tsx");
    expect(invite).toContain("/invite");
    expect(invite).toContain("scope=mine");
  });
});
