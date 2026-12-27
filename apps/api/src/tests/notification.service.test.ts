import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  selectQueue: [] as unknown[][],
  insertedValues: [] as Record<string, unknown>[],
  updatedSets: [] as Record<string, unknown>[],
  blocked: [] as number[],
  muted: [] as number[],
}));

vi.mock("@workspace/db", () => {
  const selectBuilder = () => {
    const result = state.selectQueue.shift() ?? [];
    const builder: Record<string, unknown> = {};
    builder.from = () => builder;
    builder.where = () => builder;
    builder.orderBy = () => builder;
    builder.limit = () => Promise.resolve(result);
    builder.then = (resolve: (value: unknown) => unknown) => resolve(result);
    return builder;
  };
  return {
    db: {
      select: vi.fn(() => selectBuilder()),
      insert: vi.fn(() => ({
        values: (values: Record<string, unknown>) => {
          state.insertedValues.push(values);
          const returning = () => Promise.resolve([{ id: 99, groupCount: 1, title: null, ...values }]);
          return {
            returning,
            onConflictDoNothing: () => ({ returning }),
          };
        },
      })),
      update: vi.fn(() => ({
        set: (values: Record<string, unknown>) => {
          state.updatedSets.push(values);
          return {
            where: () => ({
              returning: () => Promise.resolve([{ id: 7, type: "like", message: "liked", ...values }]),
            }),
          };
        },
      })),
    },
  };
});
vi.mock("@workspace/db/schema", () => ({
  notificationsTable: {
    id: "id", userId: "userId", actorId: "actorId", type: "type", postId: "postId",
    isRead: "isRead", createdAt: "createdAt", digestGroup: "digestGroup",
  },
  usersTable: {
    id: "id", username: "username", displayName: "displayName", avatarUrl: "avatarUrl",
    email: "email", notificationPrefs: "notificationPrefs", isDeleted: "isDeleted",
    isBanned: "isBanned", isAi: "isAi", createdAt: "createdAt",
  },
  mutedUsersTable: { muterId: "muterId", mutedId: "mutedId" },
  safetyPreferencesTable: { userId: "userId", blockedUserIds: "blockedUserIds" },
  creatorProfilesTable: { userId: "userId" },
  userTrustScoresTable: { userId: "userId", uti: "uti", activeWeeks: "activeWeeks" },
  postsTable: { authorId: "authorId", isPublished: "isPublished", isDeleted: "isDeleted" },
}));
vi.mock("drizzle-orm", () => ({
  and: (...args: unknown[]) => ({ and: args }),
  desc: (arg: unknown) => ({ desc: arg }),
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
  gte: (a: unknown, b: unknown) => ({ gte: [a, b] }),
  inArray: (a: unknown, b: unknown) => ({ inArray: [a, b] }),
  count: () => "count",
  isNull: (a: unknown) => ({ isNull: a }),
}));
vi.mock("../lib/socket", () => ({ emitToUser: vi.fn() }));
vi.mock("../lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));
vi.mock("../features/notifications/push.service", () => ({
  sendPushToUser: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../features/email/email.service", () => ({
  sendEmail: vi.fn().mockResolvedValue({ ok: true, provider: "test" }),
  getPublicAppUrl: () => "https://quillhive.example",
}));
vi.mock("../features/safety/blocks.service", () => ({
  getBlockedByUser: vi.fn(async () => state.blocked),
  getMutedByUser: vi.fn(async () => state.muted),
}));

const recipient = (prefs: unknown = null) => [{
  id: 9, email: "recipient@example.com", notificationPrefs: prefs, isDeleted: false,
}];
const actor = [{ id: 5, username: "ada", displayName: "Ada", avatarUrl: null }];

async function mocks() {
  const { emitToUser } = await import("../lib/socket");
  const { sendPushToUser } = await import("../features/notifications/push.service");
  const { sendEmail } = await import("../features/email/email.service");
  return { emitToUser, sendPushToUser, sendEmail };
}

describe("notify()", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.selectQueue = [];
    state.insertedValues = [];
    state.updatedSets = [];
    state.blocked = [];
    state.muted = [];
  });

  it("exports notify function", async () => {
    const mod = await import("../features/notifications/notification.service");
    expect(typeof mod.notify).toBe("function");
  });

  it("skips self-notifications", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    const { emitToUser, sendPushToUser } = await mocks();
    await notify({ userId: 42, actorId: 42, type: "like", message: "liked your post" });
    expect(state.insertedValues).toHaveLength(0);
    expect(emitToUser).not.toHaveBeenCalled();
    expect(sendPushToUser).not.toHaveBeenCalled();
  });

  it("stores system notifications with a null actor (not actor_id = 0)", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    const { emitToUser } = await mocks();
    state.selectQueue = [recipient()];
    await notify({
      userId: 9,
      type: "system",
      title: "Your boost campaign has ended",
      message: "Boost again to keep the momentum going.",
      url: "/promotions",
    });
    expect(state.insertedValues).toHaveLength(1);
    expect(state.insertedValues[0]).toMatchObject({ userId: 9, actorId: null, type: "system", url: "/promotions" });
    expect(emitToUser).toHaveBeenCalledWith(9, "notification:new", expect.objectContaining({ type: "system" }));
  });

  it("treats actorId === userId as a system notification for self types", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    state.selectQueue = [recipient()];
    await notify({ userId: 9, actorId: 9, type: "system", message: "Your ad is live", url: "/ads" });
    expect(state.insertedValues[0]).toMatchObject({ actorId: null });
  });

  it("does not create a row when in-app delivery is off for the type", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    const { emitToUser, sendPushToUser, sendEmail } = await mocks();
    state.selectQueue = [recipient({ like: { inApp: false, push: false, email: false } })];
    await notify({ userId: 9, actorId: 5, type: "like", message: "liked your post", postId: 10 });
    expect(state.insertedValues).toHaveLength(0);
    expect(emitToUser).not.toHaveBeenCalled();
    expect(sendPushToUser).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("still pushes when in-app is off but push is on, without creating a row", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    const { emitToUser, sendPushToUser } = await mocks();
    state.selectQueue = [recipient({ comment: { inApp: false, push: true, email: false } }), actor];
    await notify({ userId: 9, actorId: 5, type: "comment", message: "commented on your post", postId: 10 });
    expect(state.insertedValues).toHaveLength(0);
    expect(emitToUser).not.toHaveBeenCalled();
    expect(sendPushToUser).toHaveBeenCalledWith(9, expect.objectContaining({ type: "comment", url: "/post/10" }));
  });

  it("applies product defaults when the user never saved preferences (comment pushes, like does not)", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    const { sendPushToUser } = await mocks();
    state.selectQueue = [recipient(), actor];
    await notify({ userId: 9, actorId: 5, type: "comment", message: "commented on your post", postId: 10 });
    expect(sendPushToUser).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    state.selectQueue = [recipient(), actor, []];
    await notify({ userId: 9, actorId: 5, type: "like", message: "liked your post", postId: 10 });
    expect(sendPushToUser).not.toHaveBeenCalled();
  });

  it("sends email when the email channel is on (mention default) and not when saved off", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    const { sendEmail } = await mocks();
    state.selectQueue = [recipient(), actor];
    await notify({ userId: 9, actorId: 5, type: "mention", message: "mentioned you in a post", postId: 10 });
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "recipient@example.com" }));

    vi.clearAllMocks();
    state.selectQueue = [recipient({ mention: { inApp: true, push: true, email: false } }), actor];
    await notify({ userId: 9, actorId: 5, type: "mention", message: "mentioned you in a post", postId: 10 });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("suppresses notifications from blocked or muted actors", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    const { emitToUser } = await mocks();
    state.blocked = [5];
    state.selectQueue = [recipient()];
    await notify({ userId: 9, actorId: 5, type: "mention", message: "mentioned you", postId: 10 });
    expect(state.insertedValues).toHaveLength(0);
    expect(emitToUser).not.toHaveBeenCalled();

    state.blocked = [];
    state.muted = [5];
    state.selectQueue = [recipient()];
    await notify({ userId: 9, actorId: 5, type: "follow", message: "started following you" });
    expect(state.insertedValues).toHaveLength(0);
  });

  it("deduplicates follow notifications within an hour using persisted rows", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    state.selectQueue = [recipient(), [{ id: 123 }]];
    await notify({ userId: 9, actorId: 5, type: "follow", message: "started following you" });
    expect(state.insertedValues).toHaveLength(0);
  });

  it("aggregates likes from different actors but not repeat likes from the same actor", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    const existing = { id: 7, userId: 9, actorId: 4, type: "like", postId: 10, groupCount: 1, url: "/post/10" };
    state.selectQueue = [recipient(), actor, [existing]];
    await notify({ userId: 9, actorId: 5, type: "like", message: "Ada liked your post", postId: 10 });
    expect(state.insertedValues).toHaveLength(0);
    expect(state.updatedSets[0]).toMatchObject({ actorId: 5, groupCount: 2 });

    state.updatedSets = [];
    const sameActorExisting = { ...existing, actorId: 5, groupCount: 2 };
    state.selectQueue = [recipient(), actor, [sameActorExisting]];
    await notify({ userId: 9, actorId: 5, type: "like", message: "Ada liked your post", postId: 10 });
    expect(state.updatedSets[0]).toMatchObject({ actorId: 5, groupCount: 2 });
  });

  it("persists custom entity deep links", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    state.selectQueue = [recipient()];
    await notify({
      userId: 9,
      type: "system",
      title: "New opportunity application",
      message: "Someone applied to your opportunity.",
      url: "/opportunities/42",
    });
    expect(state.insertedValues[0]).toMatchObject({ url: "/opportunities/42" });
  });
});

describe("official notices", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.selectQueue = [];
    state.insertedValues = [];
    state.blocked = [];
    state.muted = [];
  });

  it("blocks official_notice through the generic notification helper", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    await notify({ userId: 9, type: "official_notice", message: "spoofed" } as never);
    expect(state.insertedValues).toHaveLength(0);
  });

  it("creates official notices only through the dedicated helper, ignoring in-app preference", async () => {
    const { notifyOfficialNotice } = await import("../features/notifications/notification.service");
    const { emitToUser } = await mocks();
    state.selectQueue = [recipient({ official_notice: { inApp: false, push: false, email: false } })];
    await notifyOfficialNotice({ userId: 9, message: "verified staff message" });
    expect(state.insertedValues[0]).toMatchObject({ type: "official_notice" });
    expect(emitToUser).toHaveBeenCalledWith(
      9,
      "notification:new",
      expect.objectContaining({ type: "official_notice", message: "verified staff message" }),
    );
  });
});

describe("verb-only messages, dedupe, aggregation, revalidation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.selectQueue = [];
    state.insertedValues = [];
    state.updatedSets = [];
    state.blocked = [];
    state.muted = [];
  });

  it("strips the actor name from stored messages (no 'Ada Ada liked')", async () => {
    const { notify, stripActorPrefix } = await import("../features/notifications/notification.service");
    expect(stripActorPrefix("Ada liked your post", { displayName: "Ada", username: "ada" }))
      .toBe("liked your post");
    expect(stripActorPrefix("@ada followed you", { displayName: "Ada", username: "ada" }))
      .toBe("followed you");
    expect(stripActorPrefix("Ada Lovelace was a pioneer", { displayName: "Ada", username: "ada" }))
      .toBe("Ada Lovelace was a pioneer");
    state.selectQueue = [recipient(), actor, []];
    await notify({ userId: 9, actorId: 5, type: "comment", message: "Ada commented on your post", postId: 10 });
    expect(state.insertedValues[0]).toMatchObject({ message: "commented on your post" });
  });

  it("deduplicates by digestGroup event key", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    state.selectQueue = [recipient(), actor, [{ id: 55 }]];
    await notify({
      userId: 9, actorId: 5, type: "mention", message: "mentioned you",
      postId: 10, digestGroup: "mention:10",
    });
    expect(state.insertedValues).toHaveLength(0);
  });

  it("counts distinct people in like aggregation (A then B then A = 2)", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    const existing = {
      id: 7, userId: 9, actorId: 4, type: "like", postId: 10,
      groupCount: 2, groupActorIds: [4, 5], url: "/post/10",
    };
    state.selectQueue = [recipient(), actor, [existing]];
    await notify({ userId: 9, actorId: 5, type: "like", message: "liked your post", postId: 10 });
    expect(state.updatedSets[0]).toMatchObject({ groupCount: 2, groupActorIds: [4, 5] });
  });

  it("drops notifications from banned actors and to banned recipients", async () => {
    const { notify } = await import("../features/notifications/notification.service");
    state.selectQueue = [recipient(), [{ ...actor[0], isBanned: true }]];
    await notify({ userId: 9, actorId: 5, type: "comment", message: "commented", postId: 10 });
    expect(state.insertedValues).toHaveLength(0);

    state.selectQueue = [[{ ...recipient()[0], isBanned: true }]];
    await notify({ userId: 9, actorId: 5, type: "comment", message: "commented", postId: 10 });
    expect(state.insertedValues).toHaveLength(0);
  });

  it("audience targeting matches creators/readers/new/power users", async () => {
    const { audienceMatches } = await import("../features/notifications/notification.service");
    const now = new Date("2026-12-27T00:00:00Z");
    const base = {
      createdAt: new Date("2026-01-01T00:00:00Z"),
      hasCreatorProfile: false, publishedPostCount: 0, trustUti: 0, activeWeeks: 0,
    };
    expect(audienceMatches("readers", base, now)).toBe(true);
    expect(audienceMatches("creators", base, now)).toBe(false);
    expect(audienceMatches("creators", { ...base, publishedPostCount: 2 }, now)).toBe(true);
    expect(audienceMatches("new_users", { ...base, createdAt: new Date("2026-12-20T00:00:00Z") }, now)).toBe(true);
    expect(audienceMatches("new_users", base, now)).toBe(false);
    expect(audienceMatches("power_users", { ...base, trustUti: 69 }, now)).toBe(true);
    expect(audienceMatches("power_users", { ...base, activeWeeks: 8 }, now)).toBe(true);
    expect(audienceMatches("all", base, now)).toBe(true);
  });
});

describe("official notice email (single-send, email-off honoured)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.selectQueue = [];
    state.insertedValues = [];
    state.blocked = [];
    state.muted = [];
  });

  it("emails a one-to-one notice by default and reports it", async () => {
    const { notifyOfficialNotice } = await import("../features/notifications/notification.service");
    const { sendEmail } = await mocks();
    // loadRecipient (explicit-pref check) + createNotification recipient
    state.selectQueue = [recipient(), recipient()];
    const result = await notifyOfficialNotice({
      userId: 9, message: "staff message", sendEmail: true,
    });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(result.emailSent).toBe(true);
  });

  it("honours an explicit email-off for official notices", async () => {
    const { notifyOfficialNotice } = await import("../features/notifications/notification.service");
    const { sendEmail } = await mocks();
    const prefs = { official_notice: { inApp: true, push: false, email: false } };
    state.selectQueue = [recipient(prefs), recipient(prefs)];
    const result = await notifyOfficialNotice({
      userId: 9, message: "staff message", sendEmail: true,
    });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(result.emailSent).toBe(false);
    expect(state.insertedValues).toHaveLength(1); // in-app still lands
  });

  it("broadcast-style notices do not email on the default", async () => {
    const { notifyOfficialNotice } = await import("../features/notifications/notification.service");
    const { sendEmail } = await mocks();
    state.selectQueue = [recipient()];
    await notifyOfficialNotice({ userId: 9, message: "broadcast" });
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
