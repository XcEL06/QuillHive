import { db } from "@workspace/db";
import {
  collaborationRequestsTable,
  collaborationRoomsTable,
  commissionRequestsTable,
  jobsTable,
  opportunityApplicationsTable,
  reportsTable,
  usersTable,
  workspaceReviewsTable,
} from "@workspace/db/schema";
import { and, count, desc, eq, inArray, or, sql } from "drizzle-orm";
import {
  aggregateReviews,
  canEditReview,
  checkReviewEligibility,
  type ReviewTransactionType,
  type TransactionParties,
} from "./review.logic";

export class ReviewError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }
}

async function userFlags(userId: number) {
  const [row] = await db
    .select({
      id: usersTable.id,
      username: usersTable.username,
      displayName: usersTable.displayName,
      avatarUrl: usersTable.avatarUrl,
      isAi: usersTable.isAi,
      isDeleted: usersTable.isDeleted,
      isBanned: usersTable.isBanned,
      profileVisibility: usersTable.profileVisibility,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  return row ?? null;
}

/**
 * Resolve a reviewable transaction to its two parties. Returns null
 * when the transaction does not exist (or, for rooms, when it is an
 * application room — that work is reviewed via the application itself,
 * so the same job can never collect two reviews per party).
 */
export async function resolveTransaction(
  type: ReviewTransactionType,
  transactionId: number,
): Promise<TransactionParties | null> {
  if (type === "application") {
    const [row] = await db
      .select({
        applicantId: opportunityApplicationsTable.applicantId,
        authorId: jobsTable.authorId,
        status: opportunityApplicationsTable.status,
        title: jobsTable.title,
      })
      .from(opportunityApplicationsTable)
      .innerJoin(jobsTable, eq(jobsTable.id, opportunityApplicationsTable.jobId))
      .where(eq(opportunityApplicationsTable.id, transactionId))
      .limit(1);
    if (!row) return null;
    return {
      partyIds: [row.applicantId, row.authorId],
      completed: row.status === "completed",
      title: row.title,
    };
  }
  if (type === "commission") {
    const [row] = await db
      .select({
        fromUserId: commissionRequestsTable.fromUserId,
        toCreatorId: commissionRequestsTable.toCreatorId,
        status: commissionRequestsTable.status,
        title: commissionRequestsTable.title,
      })
      .from(commissionRequestsTable)
      .where(eq(commissionRequestsTable.id, transactionId))
      .limit(1);
    if (!row) return null;
    return {
      partyIds: [row.fromUserId, row.toCreatorId],
      completed: row.status === "completed",
      title: row.title,
    };
  }
  const [room] = await db
    .select({
      status: collaborationRoomsTable.status,
      title: collaborationRoomsTable.title,
      senderId: collaborationRequestsTable.senderId,
      receiverId: collaborationRequestsTable.receiverId,
    })
    .from(collaborationRoomsTable)
    .innerJoin(
      collaborationRequestsTable,
      eq(collaborationRequestsTable.id, collaborationRoomsTable.requestId),
    )
    .where(eq(collaborationRoomsTable.id, transactionId))
    .limit(1);
  if (!room) return null;
  return {
    partyIds: [room.senderId, room.receiverId],
    completed: room.status === "completed",
    title: room.title,
  };
}

async function myReviewFor(reviewerId: number, type: ReviewTransactionType, transactionId: number) {
  const [row] = await db
    .select()
    .from(workspaceReviewsTable)
    .where(and(
      eq(workspaceReviewsTable.reviewerId, reviewerId),
      eq(workspaceReviewsTable.transactionType, type),
      eq(workspaceReviewsTable.transactionId, transactionId),
    ))
    .limit(1);
  return row ?? null;
}

const REASON_MESSAGES: Record<string, string> = {
  not_completed: "Reviews open once the work is marked completed.",
  not_a_party: "Only the two people who did this work together can review it.",
  self_review: "You cannot review yourself.",
  reviewer_is_ai: "AI accounts cannot write reviews.",
  reviewee_is_ai: "AI accounts cannot be reviewed as human counterparties.",
  already_reviewed: "You already reviewed this work. You can edit your review for 14 days.",
};

export async function getEligibility(
  reviewerId: number,
  type: ReviewTransactionType,
  transactionId: number,
) {
  const transaction = await resolveTransaction(type, transactionId);
  if (!transaction) throw new ReviewError("not_found", "Completed work not found", 404);
  const reviewer = await userFlags(reviewerId);
  if (!reviewer || reviewer.isDeleted) throw new ReviewError("not_found", "User not found", 404);
  const otherId = transaction.partyIds.find((id) => id !== reviewerId) ?? reviewerId;
  const reviewee = await userFlags(otherId);
  const existing = await myReviewFor(reviewerId, type, transactionId);
  const result = checkReviewEligibility({
    reviewerId,
    reviewerIsAi: reviewer.isAi,
    revieweeIsAi: reviewee?.isAi ?? false,
    transaction,
    alreadyReviewed: existing !== null,
  });
  return {
    eligible: result.eligible,
    reason: result.eligible ? null : result.reason,
    message: result.eligible ? null : REASON_MESSAGES[result.reason],
    title: transaction.title,
    reviewee: reviewee
      ? {
          id: reviewee.id,
          username: reviewee.username,
          displayName: reviewee.displayName,
          avatarUrl: reviewee.avatarUrl,
          isAi: reviewee.isAi,
        }
      : null,
    existingReview: existing,
  };
}

export async function createReview(
  reviewerId: number,
  type: ReviewTransactionType,
  transactionId: number,
  stars: number,
  body: string,
) {
  const eligibility = await getEligibility(reviewerId, type, transactionId);
  if (!eligibility.eligible || !eligibility.reviewee) {
    throw new ReviewError(
      eligibility.reason ?? "ineligible",
      eligibility.message ?? "You cannot review this work.",
      eligibility.reason === "already_reviewed" ? 409 : 403,
    );
  }
  let review;
  try {
    [review] = await db
      .insert(workspaceReviewsTable)
      .values({
        reviewerId,
        revieweeId: eligibility.reviewee.id,
        transactionType: type,
        transactionId,
        stars,
        body,
      })
      .returning();
  } catch (e: any) {
    // Unique index is the last line against a double-submit race.
    if (e?.code === "23505" || /unique/i.test(String(e?.message ?? ""))) {
      throw new ReviewError("already_reviewed", REASON_MESSAGES.already_reviewed, 409);
    }
    throw e;
  }
  // Notify the reviewed person; notify() applies their channel prefs
  // (in-app/push/email, quiet hours, blocks/mutes) for workspace_review.
  try {
    const { notify } = await import("../notifications/notification.service");
    await notify({
      userId: eligibility.reviewee.id,
      actorId: reviewerId,
      type: "workspace_review",
      message: `left you a ${stars}-star review for "${eligibility.title}"`,
      url: "/workspace?tab=reviews",
    });
  } catch {
    // A notification failure must not lose a saved review.
  }
  return review;
}

export async function editReview(
  userId: number,
  reviewId: number,
  stars: number,
  body: string,
) {
  const [review] = await db
    .select()
    .from(workspaceReviewsTable)
    .where(eq(workspaceReviewsTable.id, reviewId))
    .limit(1);
  if (!review) throw new ReviewError("not_found", "Review not found", 404);
  if (review.reviewerId !== userId) throw new ReviewError("forbidden", "Only the reviewer can edit this review", 403);
  if (!canEditReview(review, userId)) {
    throw new ReviewError(
      "edit_window_closed",
      review.status !== "visible"
        ? "This review was hidden by moderation and cannot be edited."
        : "Reviews can be edited for 14 days after posting.",
      409,
    );
  }
  const now = new Date();
  const [updated] = await db
    .update(workspaceReviewsTable)
    .set({ stars, body, editedAt: now, updatedAt: now })
    .where(eq(workspaceReviewsTable.id, reviewId))
    .returning();
  return updated;
}

/** Completed work the signed-in user can still review (form source). */
export async function listPendingReviews(userId: number) {
  const me = await userFlags(userId);
  if (!me || me.isAi) return [];
  const mine = await db
    .select({
      transactionType: workspaceReviewsTable.transactionType,
      transactionId: workspaceReviewsTable.transactionId,
    })
    .from(workspaceReviewsTable)
    .where(eq(workspaceReviewsTable.reviewerId, userId));
  const done = new Set(mine.map((r) => `${r.transactionType}:${r.transactionId}`));

  const [applications, commissions, rooms] = await Promise.all([
    db.select({
      id: opportunityApplicationsTable.id,
      applicantId: opportunityApplicationsTable.applicantId,
      authorId: jobsTable.authorId,
      title: jobsTable.title,
      completedAt: opportunityApplicationsTable.completedAt,
    }).from(opportunityApplicationsTable)
      .innerJoin(jobsTable, eq(jobsTable.id, opportunityApplicationsTable.jobId))
      .where(and(
        eq(opportunityApplicationsTable.status, "completed"),
        or(eq(opportunityApplicationsTable.applicantId, userId), eq(jobsTable.authorId, userId)),
      ))
      .orderBy(desc(opportunityApplicationsTable.completedAt))
      .limit(50),
    db.select({
      id: commissionRequestsTable.id,
      fromUserId: commissionRequestsTable.fromUserId,
      toCreatorId: commissionRequestsTable.toCreatorId,
      title: commissionRequestsTable.title,
      completedAt: commissionRequestsTable.completedAt,
    }).from(commissionRequestsTable)
      .where(and(
        eq(commissionRequestsTable.status, "completed"),
        or(eq(commissionRequestsTable.fromUserId, userId), eq(commissionRequestsTable.toCreatorId, userId)),
      ))
      .orderBy(desc(commissionRequestsTable.completedAt))
      .limit(50),
    db.select({
      id: collaborationRoomsTable.id,
      senderId: collaborationRequestsTable.senderId,
      receiverId: collaborationRequestsTable.receiverId,
      title: collaborationRoomsTable.title,
      completedAt: collaborationRoomsTable.updatedAt,
    }).from(collaborationRoomsTable)
      .innerJoin(collaborationRequestsTable, eq(collaborationRequestsTable.id, collaborationRoomsTable.requestId))
      .where(and(
        eq(collaborationRoomsTable.status, "completed"),
        or(eq(collaborationRequestsTable.senderId, userId), eq(collaborationRequestsTable.receiverId, userId)),
      ))
      .orderBy(desc(collaborationRoomsTable.updatedAt))
      .limit(50),
  ]);

  const candidates = [
    ...applications.map((r) => ({
      transactionType: "application" as const, transactionId: r.id, title: r.title,
      completedAt: r.completedAt, otherId: r.applicantId === userId ? r.authorId : r.applicantId,
    })),
    ...commissions.map((r) => ({
      transactionType: "commission" as const, transactionId: r.id, title: r.title,
      completedAt: r.completedAt, otherId: r.fromUserId === userId ? r.toCreatorId : r.fromUserId,
    })),
    ...rooms.map((r) => ({
      transactionType: "collaboration_room" as const, transactionId: r.id, title: r.title,
      completedAt: r.completedAt, otherId: r.senderId === userId ? r.receiverId : r.senderId,
    })),
  ].filter((c) => c.otherId !== userId && !done.has(`${c.transactionType}:${c.transactionId}`));

  if (candidates.length === 0) return [];
  const others = await db
    .select({
      id: usersTable.id, username: usersTable.username,
      displayName: usersTable.displayName, avatarUrl: usersTable.avatarUrl,
      isAi: usersTable.isAi, isDeleted: usersTable.isDeleted,
    })
    .from(usersTable)
    .where(inArray(usersTable.id, [...new Set(candidates.map((c) => c.otherId))]));
  const byId = new Map(others.map((u) => [u.id, u]));
  return candidates
    .filter((c) => {
      const other = byId.get(c.otherId);
      return other && !other.isAi && !other.isDeleted;
    })
    .map((c) => ({ ...c, reviewee: byId.get(c.otherId)! }))
    .sort((a, b) => new Date(b.completedAt ?? 0).getTime() - new Date(a.completedAt ?? 0).getTime());
}

export async function listUserReviews(
  revieweeId: number,
  viewerId: number | null,
  page: number,
  limit: number,
) {
  const reviewee = await userFlags(revieweeId);
  if (!reviewee || reviewee.isDeleted) throw new ReviewError("not_found", "User not found", 404);
  if (reviewee.isAi) {
    // AI accounts are never reviewed as humans; say so plainly.
    return {
      isAi: true,
      aggregate: aggregateReviews([]),
      reviews: [], total: 0, page, limit, totalPages: 0,
    };
  }
  if (reviewee.profileVisibility === "private" && viewerId !== revieweeId) {
    throw new ReviewError("forbidden", "This profile is private", 403);
  }
  const visible = and(
    eq(workspaceReviewsTable.revieweeId, revieweeId),
    eq(workspaceReviewsTable.status, "visible"),
  );
  const [aggRows, totalRows, rows] = await Promise.all([
    db.select({ stars: workspaceReviewsTable.stars, status: workspaceReviewsTable.status })
      .from(workspaceReviewsTable).where(visible),
    db.select({ value: count() }).from(workspaceReviewsTable).where(visible),
    db.select({
      id: workspaceReviewsTable.id,
      stars: workspaceReviewsTable.stars,
      body: workspaceReviewsTable.body,
      transactionType: workspaceReviewsTable.transactionType,
      editedAt: workspaceReviewsTable.editedAt,
      createdAt: workspaceReviewsTable.createdAt,
      reviewerId: usersTable.id,
      reviewerUsername: usersTable.username,
      reviewerDisplayName: usersTable.displayName,
      reviewerAvatarUrl: usersTable.avatarUrl,
      reviewerIsAi: usersTable.isAi,
    }).from(workspaceReviewsTable)
      .innerJoin(usersTable, eq(usersTable.id, workspaceReviewsTable.reviewerId))
      .where(visible)
      .orderBy(desc(workspaceReviewsTable.createdAt))
      .limit(limit)
      .offset((page - 1) * limit),
  ]);
  const total = Number(totalRows[0]?.value ?? 0);
  return {
    isAi: false,
    aggregate: aggregateReviews(aggRows),
    reviews: rows.map((r) => ({
      id: r.id, stars: r.stars, body: r.body,
      transactionType: r.transactionType,
      editedAt: r.editedAt, createdAt: r.createdAt,
      reviewer: {
        id: r.reviewerId, username: r.reviewerUsername,
        displayName: r.reviewerDisplayName, avatarUrl: r.reviewerAvatarUrl,
        isAi: r.reviewerIsAi,
      },
    })),
    total, page, limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

export async function reportReview(reporterId: number, reviewId: number, reason: string, category: string) {
  const [review] = await db
    .select()
    .from(workspaceReviewsTable)
    .where(eq(workspaceReviewsTable.id, reviewId))
    .limit(1);
  if (!review || review.status !== "visible") throw new ReviewError("not_found", "Review not found", 404);
  if (review.reviewerId === reporterId) {
    throw new ReviewError("forbidden", "You cannot report your own review; edit it instead.", 403);
  }
  const [existing] = await db
    .select({ id: reportsTable.id })
    .from(reportsTable)
    .where(and(
      eq(reportsTable.reporterId, reporterId),
      eq(reportsTable.targetType, "workspace_review"),
      eq(reportsTable.targetId, reviewId),
      eq(reportsTable.status, "pending"),
    ))
    .limit(1);
  if (existing) return { reported: true, duplicate: true };
  await db.insert(reportsTable).values({
    reporterId,
    targetType: "workspace_review",
    targetId: reviewId,
    reason,
    category,
  });
  return { reported: true, duplicate: false };
}

/** Admin soft-hide / restore. Hidden reviews leave lists, aggregates and Trust. */
export async function setReviewHidden(adminId: number, reviewId: number, hidden: boolean, reason?: string) {
  const now = new Date();
  const [updated] = await db
    .update(workspaceReviewsTable)
    .set(hidden
      ? { status: "hidden", hiddenById: adminId, hiddenAt: now, hiddenReason: reason ?? null, updatedAt: now }
      : { status: "visible", hiddenById: null, hiddenAt: null, hiddenReason: null, updatedAt: now })
    .where(eq(workspaceReviewsTable.id, reviewId))
    .returning();
  if (!updated) throw new ReviewError("not_found", "Review not found", 404);
  if (hidden) {
    await db.update(reportsTable)
      .set({ status: "resolved", resolvedBy: adminId, resolvedAt: now })
      .where(and(
        eq(reportsTable.targetType, "workspace_review"),
        eq(reportsTable.targetId, reviewId),
        eq(reportsTable.status, "pending"),
      ));
  }
  return updated;
}

export async function listReportedReviews(page: number, limit: number) {
  const rows = await db
    .select({
      review: workspaceReviewsTable,
      pendingReports: sql<number>`COUNT(${reportsTable.id}) FILTER (WHERE ${reportsTable.status} = 'pending')`,
    })
    .from(workspaceReviewsTable)
    .leftJoin(reportsTable, and(
      eq(reportsTable.targetType, "workspace_review"),
      eq(reportsTable.targetId, workspaceReviewsTable.id),
    ))
    .groupBy(workspaceReviewsTable.id)
    .having(sql`COUNT(${reportsTable.id}) FILTER (WHERE ${reportsTable.status} = 'pending') > 0 OR ${workspaceReviewsTable.status} = 'hidden'`)
    .orderBy(desc(workspaceReviewsTable.createdAt))
    .limit(limit)
    .offset((page - 1) * limit);
  return rows.map((r) => ({ ...r.review, pendingReports: Number(r.pendingReports ?? 0) }));
}

/**
 * Batch aggregates for list surfaces (Talent cards): one query for up
 * to 50 users instead of one request per card. Same visibility rules
 * as the single-user list — AI accounts, deleted and private-profile
 * users (unless the viewer is that user) report no reviews rather
 * than leaking an aggregate the profile page would refuse to show.
 */
export const REVIEW_AGGREGATE_BATCH_CAP = 50;

export async function listReviewAggregates(userIds: number[], viewerId: number | null) {
  const ids = [...new Set(userIds.filter((id) => Number.isInteger(id) && id > 0))]
    .slice(0, REVIEW_AGGREGATE_BATCH_CAP);
  const aggregates: Record<number, ReturnType<typeof aggregateReviews>> = {};
  for (const id of ids) aggregates[id] = aggregateReviews([]);
  if (!ids.length) return aggregates;

  const users = await db.select({
    id: usersTable.id,
    isAi: usersTable.isAi,
    isDeleted: usersTable.isDeleted,
    profileVisibility: usersTable.profileVisibility,
  }).from(usersTable).where(inArray(usersTable.id, ids));
  const visibleIds = users
    .filter((user) => !user.isAi && !user.isDeleted
      && (user.profileVisibility !== "private" || viewerId === user.id))
    .map((user) => user.id);
  if (!visibleIds.length) return aggregates;

  const rows = await db.select({
    revieweeId: workspaceReviewsTable.revieweeId,
    stars: workspaceReviewsTable.stars,
    status: workspaceReviewsTable.status,
  }).from(workspaceReviewsTable).where(and(
    inArray(workspaceReviewsTable.revieweeId, visibleIds),
    eq(workspaceReviewsTable.status, "visible"),
  ));
  const byUser = new Map<number, Array<{ stars: number; status: string }>>();
  for (const row of rows) {
    byUser.set(row.revieweeId, [...(byUser.get(row.revieweeId) ?? []), row]);
  }
  for (const id of visibleIds) {
    aggregates[id] = aggregateReviews(byUser.get(id) ?? []);
  }
  return aggregates;
}
