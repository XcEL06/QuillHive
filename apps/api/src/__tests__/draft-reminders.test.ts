import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const state: { selectResults: unknown[][] } = { selectResults: [] };
  const db: any = {};
  db.select = vi.fn(() => {
    const query: any = {
      from: () => query,
      innerJoin: () => query,
      where: () => query,
      for: () => query,
      limit: () => Promise.resolve(state.selectResults.shift() ?? []),
      // Some queries (notification preference lookup) await the builder
      // directly instead of calling .limit().
      then: (resolve: (value: unknown) => unknown) => resolve(state.selectResults.shift() ?? []),
    };
    return query;
  });
  db.transaction = vi.fn(async (callback: (tx: typeof db) => Promise<unknown>) => callback(db));
  db.insert = vi.fn(() => ({
    values: vi.fn(() => ({
      returning: vi.fn().mockResolvedValue([{
        id: 1, userId: 7, actorId: null, type: "draft_reminder",
        message: "reminder", title: null, url: "/write?draftId=42", postId: 42,
      }]),
    })),
  }));
  return { db, state };
});

vi.mock("@workspace/db", () => ({ db: mocks.db }));

import { sendDraftReminders } from "../features/scheduling/scheduling.service";

const draft = {
  id: 42,
  title: "Saved draft",
  authorId: 7,
};

describe("sendDraftReminders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.selectResults = [];
  });

  it("does not create a reminder when a selected draft no longer exists", async () => {
    mocks.state.selectResults = [[draft], [], []];

    await sendDraftReminders();

    expect(mocks.db.transaction).toHaveBeenCalledOnce();
    expect(mocks.db.insert).not.toHaveBeenCalled();
  });

  it("uses the current draft and skips reminders that already exist", async () => {
    mocks.state.selectResults = [[draft], [], [{ ...draft, title: "Updated title" }], [{ id: 10 }]];

    await sendDraftReminders();

    expect(mocks.db.insert).not.toHaveBeenCalled();
  });

  it("inserts a reminder for a still-eligible draft using its current title", async () => {
    mocks.state.selectResults = [[draft], [], [{ ...draft, title: "Current title" }], []];

    await sendDraftReminders();

    expect(mocks.db.insert).toHaveBeenCalledOnce();
    const insertQuery = mocks.db.insert.mock.results[0].value;
    expect(insertQuery.values).toHaveBeenCalledWith(expect.objectContaining({
      userId: draft.authorId,
      type: "draft_reminder",
      postId: draft.id,
      message: expect.stringContaining('"Current title"'),
    }));
  });
});
