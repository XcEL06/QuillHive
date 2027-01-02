import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { pollsTable, pollOptionsTable, pollVotesTable, postsTable, usersTable } from "@workspace/db/schema";
import { and, eq, sql, desc } from "drizzle-orm";
import { getViewerId } from "../../lib/auth-types";
import { notify } from "../notifications/notification.service";
import { attachmentsSchema } from "../uploads/upload.logic";
import { assertOwnedMediaUrls } from "../uploads/upload.ownership";
import { accessiblePostCondition, interactablePostCondition } from "../posts/postVisibility";
import { hasDuplicateOptionIds, hasDuplicateOptionLabels, pollResultsVisible } from "./pollLogic";
import { sanitizePlain } from "../../lib/sanitize";
export { hasDuplicateOptionIds, hasDuplicateOptionLabels, pollResultsVisible } from "./pollLogic";

export const pollsRouter: Router = Router();

const createPollSchema = z.object({
  postId: z.number().int().positive(),
  question: z.string().min(3).max(280),
  options: z.array(z.string().min(1).max(120)).min(2).max(8),
  allowMultiple: z.boolean().optional(),
  showResultsBeforeVoting: z.boolean().optional(),
  closesAt: z.string().datetime().optional(),
});

const voteSchema = z.object({
  optionIds: z.array(z.number().int().positive()).min(1).max(8),
});

const updatePollSchema = z.object({
  question: z.string().trim().min(3).max(280),
  options: z.array(z.string().trim().min(1).max(120)).min(2).max(8),
  allowMultiple: z.boolean(),
});

/**
 * Poll question/options are plain text, but the question is also stored
 * as the backing post's title/content/excerpt (rendered as HTML), so it
 * is stripped to plain text before it is stored anywhere.
 */
function cleanPollText(question: string, options: string[]) {
  return {
    question: sanitizePlain(question).slice(0, 280),
    options: options.map((option) => sanitizePlain(option).slice(0, 120)),
  };
}

function pollTextValid(question: string, options: string[]): boolean {
  return question.length >= 3 && options.every((option) => option.length >= 1);
}

/**
 * A poll is only readable/votable through its backing post: the post
 * must be accessible to this viewer (published, not deleted/archived/
 * expired, audience-visible, author in good standing). Returns the
 * poll row or null; callers answer 404 so private polls do not leak
 * their existence.
 */
async function loadAccessiblePoll(
  where: ReturnType<typeof eq>,
  viewerId: number | null,
  mode: "read" | "vote",
) {
  const [row] = await db
    .select({ poll: pollsTable })
    .from(pollsTable)
    .innerJoin(postsTable, eq(postsTable.id, pollsTable.postId))
    .where(and(
      where,
      eq(pollsTable.isDeleted, false),
      mode === "vote"
        ? interactablePostCondition(viewerId)
        : and(accessiblePostCondition(viewerId), eq(postsTable.isPublished, true)),
    ));
  return row?.poll ?? null;
}

async function loadPollWithResults(pollId: number, viewerId: number | null) {
  const [poll] = await db.select().from(pollsTable)
    .where(and(eq(pollsTable.id, pollId), eq(pollsTable.isDeleted, false)));
  if (!poll) return null;

  const options = await db
    .select()
    .from(pollOptionsTable)
    .where(eq(pollOptionsTable.pollId, pollId))
    .orderBy(pollOptionsTable.position);

  let myVotes: number[] = [];
  if (viewerId) {
    const votes = await db
      .select({ optionId: pollVotesTable.optionId })
      .from(pollVotesTable)
      .where(and(eq(pollVotesTable.pollId, pollId), eq(pollVotesTable.userId, viewerId)));
    myVotes = votes.map((v) => v.optionId);
  }

  const isClosed = poll.closesAt ? poll.closesAt.getTime() < Date.now() : false;
  const resultsVisible = pollResultsVisible({
    showResultsBeforeVoting: poll.showResultsBeforeVoting !== false,
    myVotes,
    isAuthor: viewerId !== null && viewerId === poll.authorId,
    isClosed,
  });
  const totalVotes = options.reduce((sum, o) => sum + o.voteCount, 0);
  return {
    id: poll.id,
    postId: poll.postId,
    authorId: poll.authorId,
    question: poll.question,
    allowMultiple: poll.allowMultiple,
    showResultsBeforeVoting: poll.showResultsBeforeVoting !== false,
    resultsVisible,
    closesAt: poll.closesAt,
    createdAt: poll.createdAt,
    // Hidden results are null, not zero: zero would be a false count.
    totalVotes: resultsVisible ? totalVotes : null,
    myVotes,
    isClosed,
    options: options.map((o) => ({
      id: o.id,
      label: o.label,
      position: o.position,
      voteCount: resultsVisible ? o.voteCount : null,
    })),
  };
}

/** Standalone poll creation - creates the backing post + poll in one shot */
const standalonePollSchema = z.object({
  question: z.string().min(3).max(280),
  options: z.array(z.string().min(1).max(120)).min(2).max(8),
  durationHours: z.coerce.number().int().min(1).max(336).optional(),
  multipleChoice: z.boolean().optional(),
  showResultsBeforeVoting: z.boolean().optional(),
  attachments: attachmentsSchema.optional(),
});

pollsRouter.post("/standalone", async (req, res) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  const parsed = standalonePollSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid poll data", issues: parsed.error.issues });
  }

  const { durationHours, multipleChoice, showResultsBeforeVoting, attachments } = parsed.data;
  const { question, options } = cleanPollText(parsed.data.question, parsed.data.options);
  if (!pollTextValid(question, options)) {
    return res.status(400).json({ error: "Invalid poll data" });
  }
  if (hasDuplicateOptionLabels(options)) {
    return res.status(400).json({ error: "Poll options must be unique" });
  }
  const ownership = await assertOwnedMediaUrls(userId, (attachments ?? []).map((a) => a.url));
  if (!ownership.ok) return res.status(ownership.status).json({ error: ownership.error });
  const closesAt = durationHours ? new Date(Date.now() + durationHours * 60 * 60 * 1000) : null;

  // Backing post + poll + options in one transaction: a failed poll
  // insert must not leave an orphan question post in the feed.
  const poll = await db.transaction(async (tx) => {
    const [post] = await tx
      .insert(postsTable)
      .values({
        authorId: userId,
        title: question.slice(0, 180),
        content: question,
        attachments: JSON.stringify(attachments ?? []),
        isPublished: true,
      } as any)
      .returning();
    const [created] = await tx
      .insert(pollsTable)
      .values({
        postId: post.id,
        authorId: userId,
        question,
        allowMultiple: multipleChoice ?? false,
        showResultsBeforeVoting: showResultsBeforeVoting ?? false,
        closesAt,
      })
      .returning();
    await tx.insert(pollOptionsTable).values(
      options.map((label, idx) => ({ pollId: created.id, label, position: idx })),
    );
    return created;
  });

  const result = await loadPollWithResults(poll.id, userId);
  return res.status(201).json({ ...result, pollId: poll.id, postId: poll.postId });
});

pollsRouter.post("/", async (req, res) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  const parsed = createPollSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid poll", issues: parsed.error.issues });
  }

  const cleanCreate = cleanPollText(parsed.data.question, parsed.data.options);
  if (!pollTextValid(cleanCreate.question, cleanCreate.options)) {
    return res.status(400).json({ error: "Invalid poll" });
  }
  if (hasDuplicateOptionLabels(cleanCreate.options)) {
    return res.status(400).json({ error: "Poll options must be unique" });
  }
  const [post] = await db.select().from(postsTable).where(eq(postsTable.id, parsed.data.postId));
  if (!post) return res.status(404).json({ error: "Post not found" });
  if (post.authorId !== userId) return res.status(403).json({ error: "Forbidden" });

  const [existing] = await db.select().from(pollsTable).where(eq(pollsTable.postId, parsed.data.postId));
  if (existing) return res.status(409).json({ error: "Poll already exists for this post" });

  const poll = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(pollsTable)
      .values({
        postId: parsed.data.postId,
        authorId: userId,
        question: cleanCreate.question,
        allowMultiple: parsed.data.allowMultiple ?? false,
        showResultsBeforeVoting: parsed.data.showResultsBeforeVoting ?? true,
        closesAt: parsed.data.closesAt ? new Date(parsed.data.closesAt) : null,
      })
      .returning();
    await tx.insert(pollOptionsTable).values(
      cleanCreate.options.map((label, idx) => ({ pollId: created.id, label, position: idx })),
    );
    return created;
  });

  const result = await loadPollWithResults(poll.id, userId);
  return res.status(201).json(result);
});

pollsRouter.patch("/:id", async (req, res) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  const pollId = Number(req.params.id);
  if (!Number.isInteger(pollId) || pollId <= 0) {
    return res.status(400).json({ error: "Invalid poll id" });
  }

  const parsed = updatePollSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid poll", issues: parsed.error.issues });
  }
  const cleanUpdate = cleanPollText(parsed.data.question, parsed.data.options);
  if (!pollTextValid(cleanUpdate.question, cleanUpdate.options)) {
    return res.status(400).json({ error: "Invalid poll" });
  }
  const question = cleanUpdate.question;
  const options = cleanUpdate.options;
  if (new Set(options.map((label) => label.toLocaleLowerCase())).size !== options.length) {
    return res.status(400).json({ error: "Poll options must be unique" });
  }

  const [poll] = await db.select().from(pollsTable).where(eq(pollsTable.id, pollId));
  if (!poll) return res.status(404).json({ error: "Poll not found" });
  if (poll.authorId !== userId) return res.status(403).json({ error: "Forbidden" });

  const currentOptions = await db
    .select({ label: pollOptionsTable.label })
    .from(pollOptionsTable)
    .where(eq(pollOptionsTable.pollId, pollId))
    .orderBy(pollOptionsTable.position);
  const [{ voteCount }] = await db
    .select({ voteCount: sql<number>`count(*)::int` })
    .from(pollVotesTable)
    .where(eq(pollVotesTable.pollId, pollId));
  const optionsChanged = currentOptions.length !== options.length ||
    currentOptions.some((option, index) => option.label !== options[index]);

  if (voteCount > 0 && (optionsChanged || parsed.data.allowMultiple !== poll.allowMultiple)) {
    return res.status(409).json({ error: "Poll options and voting rules cannot be changed after voting begins." });
  }

  await db.transaction(async (tx) => {
    await tx.update(pollsTable).set({
      question,
      allowMultiple: parsed.data.allowMultiple,
    }).where(eq(pollsTable.id, pollId));
    await tx.update(postsTable).set({
      title: question.slice(0, 180),
      content: question,
      excerpt: question,
      updatedAt: new Date(),
    }).where(eq(postsTable.id, poll.postId));
    if (optionsChanged) {
      await tx.delete(pollOptionsTable).where(eq(pollOptionsTable.pollId, pollId));
      await tx.insert(pollOptionsTable).values(options.map((label, position) => ({
        pollId,
        label,
        position,
      })));
    }
  });

  return res.json(await loadPollWithResults(pollId, userId));
});

pollsRouter.get("/post/:postId", async (req, res) => {
  const postId = Number(req.params.postId);
  if (!Number.isInteger(postId) || postId <= 0) {
    return res.status(400).json({ error: "Invalid post id" });
  }
  const viewerId = getViewerId(req);
  const poll = await loadAccessiblePoll(eq(pollsTable.postId, postId), viewerId, "read");
  if (!poll) return res.status(404).json({ error: "No poll for this post" });
  const result = await loadPollWithResults(poll.id, viewerId);
  return res.json(result);
});

pollsRouter.get("/:id", async (req, res) => {
  const pollId = Number(req.params.id);
  if (!Number.isInteger(pollId) || pollId <= 0) {
    return res.status(400).json({ error: "Invalid poll id" });
  }
  const viewerId = getViewerId(req);
  const poll = await loadAccessiblePoll(eq(pollsTable.id, pollId), viewerId, "read");
  if (!poll) return res.status(404).json({ error: "Poll not found" });
  const result = await loadPollWithResults(pollId, viewerId);
  if (!result) return res.status(404).json({ error: "Poll not found" });
  return res.json(result);
});

pollsRouter.post("/:id/vote", async (req, res) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  const pollId = Number(req.params.id);
  if (!Number.isInteger(pollId) || pollId <= 0) {
    return res.status(400).json({ error: "Invalid poll id" });
  }

  const parsed = voteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid vote" });
  if (hasDuplicateOptionIds(parsed.data.optionIds)) {
    return res.status(400).json({ error: "Duplicate option ids" });
  }

  const poll = await loadAccessiblePoll(eq(pollsTable.id, pollId), userId, "vote");
  if (!poll) return res.status(404).json({ error: "Poll not found" });
  if (poll.closesAt && poll.closesAt.getTime() < Date.now()) {
    return res.status(403).json({ error: "Poll closed" });
  }
  if (!poll.allowMultiple && parsed.data.optionIds.length > 1) {
    return res.status(400).json({ error: "This poll allows only one option" });
  }

  const validOptions = await db
    .select({ id: pollOptionsTable.id })
    .from(pollOptionsTable)
    .where(eq(pollOptionsTable.pollId, pollId));
  const validIds = new Set(validOptions.map((o) => o.id));
  if (!parsed.data.optionIds.every((id) => validIds.has(id))) {
    return res.status(400).json({ error: "Unknown option id" });
  }

  // Atomic vote replacement: prior-vote removal, new votes and the
  // denormalised counts move together or not at all, and counts are
  // recomputed from the votes table inside the transaction so they
  // can never drift from the rows (concurrent votes included). The
  // poll row lock serialises voters on the same poll.
  const { hadPreviousVote } = await db.transaction(async (tx) => {
    await tx.select({ id: pollsTable.id }).from(pollsTable)
      .where(eq(pollsTable.id, pollId)).for("update");
    const previousVotes = await tx
      .select({ optionId: pollVotesTable.optionId })
      .from(pollVotesTable)
      .where(and(eq(pollVotesTable.pollId, pollId), eq(pollVotesTable.userId, userId)));
    await tx
      .delete(pollVotesTable)
      .where(and(eq(pollVotesTable.pollId, pollId), eq(pollVotesTable.userId, userId)));
    await tx.insert(pollVotesTable).values(
      parsed.data.optionIds.map((optionId) => ({ pollId, optionId, userId })),
    ).onConflictDoNothing();
    await tx.update(pollOptionsTable)
      .set({
        voteCount: sql`(SELECT count(*)::int FROM poll_votes WHERE poll_votes.option_id = ${pollOptionsTable.id})`,
      })
      .where(eq(pollOptionsTable.pollId, pollId));
    return { hadPreviousVote: previousVotes.length > 0 };
  });

  // Notify the poll author (best-effort; no notification on vote-changes)
  if (!hadPreviousVote) {
    await notify({
      userId: poll.authorId,
      actorId: userId,
      type: "poll_vote",
      message: "voted on your poll",
      postId: poll.postId,
      digestGroup: `poll:${pollId}`,
    });
  }

  const result = await loadPollWithResults(pollId, userId);
  return res.json(result);
});

/**
 * Voters per option. Vote casts are public-by-design like Twitter
 * polls, but only through an accessible backing post, only when the
 * poll's results are visible to this viewer, and only for live
 * (not banned/deleted) voter accounts.
 */
pollsRouter.get("/:id/voters", async (req, res) => {
  const pollId = Number(req.params.id);
  if (!Number.isInteger(pollId) || pollId <= 0) {
    return res.status(400).json({ error: "Invalid poll id" });
  }
  const optionId = req.query.optionId ? Number(req.query.optionId) : null;
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const offset = Math.min(100_000, Math.max(0, Number(req.query.offset) || 0));
  const viewerId = getViewerId(req);
  const poll = await loadAccessiblePoll(eq(pollsTable.id, pollId), viewerId, "read");
  if (!poll) return res.status(404).json({ error: "Poll not found" });
  const [myVote] = viewerId !== null
    ? await db.select({ id: pollVotesTable.id }).from(pollVotesTable)
        .where(and(eq(pollVotesTable.pollId, pollId), eq(pollVotesTable.userId, viewerId))).limit(1)
    : [];
  const resultsVisible = pollResultsVisible({
    showResultsBeforeVoting: poll.showResultsBeforeVoting !== false,
    myVotes: myVote ? [1] : [],
    isAuthor: viewerId !== null && viewerId === poll.authorId,
    isClosed: poll.closesAt ? poll.closesAt.getTime() < Date.now() : false,
  });
  if (!resultsVisible) return res.status(403).json({ error: "Results are hidden until you vote" });

  const whereClause = optionId
    ? and(eq(pollVotesTable.pollId, pollId), eq(pollVotesTable.optionId, optionId))
    : eq(pollVotesTable.pollId, pollId);

  const rows = await db
    .select({
      voteId: pollVotesTable.id,
      optionId: pollVotesTable.optionId,
      createdAt: pollVotesTable.createdAt,
      userId: usersTable.id,
      username: usersTable.username,
      displayName: usersTable.displayName,
      avatarUrl: usersTable.avatarUrl,
      isAi: usersTable.isAi,
    })
    .from(pollVotesTable)
    .innerJoin(usersTable, and(
      eq(usersTable.id, pollVotesTable.userId),
      eq(usersTable.isBanned, false),
      eq(usersTable.isDeleted, false),
    ))
    .where(whereClause)
    .orderBy(desc(pollVotesTable.createdAt))
    .limit(limit + 1)
    .offset(offset);

  res.setHeader("X-Has-More", String(rows.length > limit));
  return res.json(
    rows.slice(0, limit).map((r) => ({
      voteId: r.voteId,
      optionId: r.optionId,
      votedAt: r.createdAt,
      user: { id: r.userId, username: r.username, displayName: r.displayName, avatarUrl: r.avatarUrl, isAi: r.isAi === true },
    })),
  );
});

/** Close your own poll now (results become visible, voting stops). */
pollsRouter.post("/:id/close", async (req, res) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const pollId = Number(req.params.id);
  if (!Number.isInteger(pollId) || pollId <= 0) return res.status(400).json({ error: "Invalid poll id" });
  const [poll] = await db.select().from(pollsTable)
    .where(and(eq(pollsTable.id, pollId), eq(pollsTable.isDeleted, false)));
  if (!poll) return res.status(404).json({ error: "Poll not found" });
  if (poll.authorId !== userId) return res.status(403).json({ error: "Forbidden" });
  if (poll.closesAt && poll.closesAt.getTime() <= Date.now()) {
    return res.json(await loadPollWithResults(pollId, userId));
  }
  await db.update(pollsTable).set({ closesAt: new Date() }).where(eq(pollsTable.id, pollId));
  // Poll-ended notification to voters (not the author who closed it).
  // Capped and deduped per poll forever, so a retried close cannot
  // re-notify. Natural expiry has no scheduler hook yet, voters of a
  // poll that simply runs out its clock are not notified (reported).
  try {
    const voters = await db.selectDistinct({ userId: pollVotesTable.userId })
      .from(pollVotesTable)
      .where(eq(pollVotesTable.pollId, pollId))
      .limit(500);
    await Promise.all(voters
      .filter((voter) => voter.userId !== userId)
      .map((voter) => notify({
        userId: voter.userId,
        actorId: userId,
        type: "system",
        title: "Poll ended",
        message: `The poll "${poll.question.slice(0, 120)}" has ended. See the final results.`,
        url: `/post/${poll.postId}`,
        digestGroup: `poll_ended:${pollId}`,
        dedupeWindowMs: 0,
      }).catch(() => undefined)));
  } catch {
    // Notification failure must not fail the close.
  }
  return res.json(await loadPollWithResults(pollId, userId));
});

/** Soft-delete your own poll. Rows stay for reports/appeals evidence. */
pollsRouter.delete("/:id", async (req, res) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const pollId = Number(req.params.id);
  if (!Number.isInteger(pollId) || pollId <= 0) return res.status(400).json({ error: "Invalid poll id" });
  const [poll] = await db.select().from(pollsTable)
    .where(and(eq(pollsTable.id, pollId), eq(pollsTable.isDeleted, false)));
  if (!poll) return res.status(404).json({ error: "Poll not found" });
  if (poll.authorId !== userId) return res.status(403).json({ error: "Forbidden" });
  await db.update(pollsTable).set({ isDeleted: true }).where(eq(pollsTable.id, pollId));
  return res.json({ ok: true });
});
