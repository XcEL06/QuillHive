import { db } from "@workspace/db";
import {
  conversationsTable,
  conversationParticipantsTable,
  messagesTable,
  usersTable,
  followsTable,
  paymentProposalsTable,
  postsTable,
  seriesTable,
  chainsTable,
  chainEntriesTable,
  portfolioItemsTable,
  uploadedFilesTable,
  messageReactionsTable,
} from "@workspace/db/schema";
import { eq, and, desc, ne, isNull, inArray, lt, gte, sql } from "drizzle-orm";
import { getUserWithCounts } from "../profiles/profile.service";
import { emitToConversation, emitToUser } from "../../lib/socket";
import { getOfficialSystemAccountId } from "../../lib/officialSystemAccount";
import { getBlockedByUser, getMutedByUser, isBlockedBetween } from "../safety/blocks.service";
import { postVisibilityCondition } from "../posts/postVisibility";
import { getPortfolioItems } from "../gallery/gallery.service";
import { canViewProfile } from "../profiles/profileAccess.service";
import { resolveNotificationPrefs } from "../notifications/notificationPrefs";
import { isFeatureEnabled } from "../../lib/featureFlags";
import {
  canModifyOwnMessage,
  isWithinMessageEditWindow,
  MESSAGE_EDIT_WINDOW_MS,
  canTransitionPaymentProposal,
  clampPageLimit,
  parseConversationPage,
  validateMessageReaction,
  directPairKey,
  parseMessageCursor,
  pendingRequestLimit,
  validateMessageContent,
  validatePaymentProposal,
} from "./messaging.logic";

type ConversationContext = { type: "post" | "series" | "chain" | "project"; id: number };

export function shouldRequireMessageRequest(allowMessagesFromAnyone: boolean, recipientFollowsSender: boolean) {
  return !allowMessagesFromAnyone && !recipientFollowsSender;
}

async function hasBlockedConversationParticipant(viewerId: number, conversationId: number, isGroup: boolean) {
  if (isGroup) return false;
  const participants = await db.select({ userId: conversationParticipantsTable.userId })
    .from(conversationParticipantsTable)
    .where(eq(conversationParticipantsTable.conversationId, conversationId));
  const other = participants.find((participant) => participant.userId !== viewerId);
  return other ? isBlockedBetween(viewerId, other.userId) : false;
}

/** Feature flag governing each DM context-card type, if any. */
export const CONTEXT_FEATURE_FLAGS: Record<ConversationContext["type"], string | null> = {
  post: null,
  series: "series_enabled",
  chain: "chains_enabled",
  project: "gallery_enabled",
};

async function getVisibleContext(context: ConversationContext | null, viewerId: number, otherUserId: number) {
  if (!context) return null;
  // Flag-off leak: a series/chain/project context card must not show its
  // title in DM previews (or be attachable to a new thread) while the
  // feature is off, even for threads created while it was on.
  const flag = CONTEXT_FEATURE_FLAGS[context.type];
  if (flag && !(await isFeatureEnabled(flag))) return null;
  if (await isBlockedBetween(viewerId, otherUserId)) return null;
  if (context.type === "post") {
    const [post] = await db.select({ id: postsTable.id, title: postsTable.title })
      .from(postsTable)
      .where(and(eq(postsTable.id, context.id), eq(postsTable.isPublished, true), eq(postsTable.isDeleted, false),
        postVisibilityCondition(viewerId), postVisibilityCondition(otherUserId)));
    return post ? { type: "post", id: post.id, title: post.title || "Post", url: `/post/${post.id}` } : null;
  }
  if (context.type === "project") {
    const [project] = await db.select({
      id: portfolioItemsTable.id,
      userId: portfolioItemsTable.userId,
      title: portfolioItemsTable.title,
    }).from(portfolioItemsTable).where(eq(portfolioItemsTable.id, context.id));
    if (!project) return null;
    const [viewerItem, participantItem, [owner]] = await Promise.all([
      getPortfolioItems(project.userId, viewerId),
      getPortfolioItems(project.userId, otherUserId),
      db.select().from(usersTable).where(eq(usersTable.id, project.userId)).limit(1),
    ]);
    if (!owner || !(await canViewProfile(owner, viewerId)) || !(await canViewProfile(owner, otherUserId))) return null;
    if (!viewerItem.some(item => item.id === project.id) || !participantItem.some(item => item.id === project.id)) return null;
    return { type: "project", id: project.id, title: project.title, url: `/portfolio/${encodeURIComponent(owner.username)}` };
  }
  if (context.type === "series") {
    const [series] = await db.select({ id: seriesTable.id, title: seriesTable.title })
      .from(seriesTable).where(eq(seriesTable.id, context.id));
    if (!series) return null;
    const [visiblePost] = await db.select({ id: postsTable.id }).from(postsTable)
      .where(and(eq(postsTable.seriesId, series.id), eq(postsTable.isPublished, true), eq(postsTable.isDeleted, false),
        postVisibilityCondition(viewerId), postVisibilityCondition(otherUserId))).limit(1);
    return visiblePost ? { type: "series", id: series.id, title: series.title, url: `/series/${series.id}` } : null;
  }
  const [chain] = await db.select({ id: chainsTable.id, title: chainsTable.title, creatorId: chainsTable.creatorId, isPublic: chainsTable.isPublic })
    .from(chainsTable).where(eq(chainsTable.id, context.id));
  if (!chain || !chain.isPublic) return null;
  const [visibleEntry] = await db.select({ id: chainEntriesTable.id })
    .from(chainEntriesTable)
    .innerJoin(postsTable, eq(chainEntriesTable.postId, postsTable.id))
    .where(and(eq(chainEntriesTable.chainId, chain.id), eq(postsTable.isPublished, true), eq(postsTable.isDeleted, false),
      postVisibilityCondition(viewerId), postVisibilityCondition(otherUserId))).limit(1);
  return visibleEntry ? { type: "chain", id: chain.id, title: chain.title, url: `/chains/${chain.id}` } : null;
}

function participantFields() {
  return {
  id: usersTable.id,
  username: usersTable.username,
  displayName: usersTable.displayName,
  avatarUrl: usersTable.avatarUrl,
  isOfficialAccount: usersTable.isOfficialAccount,
  isAi: usersTable.isAi,
  isDeleted: usersTable.isDeleted,
    isBanned: usersTable.isBanned,
  };
}

/**
 * Conversation list in a constant number of queries (was: ~5 queries per
 * conversation — participations, conversation, participants, a user lookup
 * per participant, last message, sender). Ordering is by conversation
 * updatedAt desc, matching the previous sort.
 */
export async function getConversations(
  viewerId: number,
  query: { limit?: unknown; offset?: unknown } = {},
) {
  const page = parseConversationPage(query);
  // Fetch one extra row so hasMore is exact, not guessed from page size.
  const fetched = await db
    .select({ conversation: conversationsTable, unreadCount: conversationParticipantsTable.unreadCount })
    .from(conversationParticipantsTable)
    .innerJoin(conversationsTable, eq(conversationsTable.id, conversationParticipantsTable.conversationId))
    .where(eq(conversationParticipantsTable.userId, viewerId))
    .orderBy(desc(conversationsTable.updatedAt), desc(conversationsTable.id))
    .limit(page.limit + 1)
    .offset(page.offset);
  const hasMore = fetched.length > page.limit;
  const rows = hasMore ? fetched.slice(0, page.limit) : fetched;
  const visible = rows.filter(({ conversation }) =>
    !(conversation.requestRecipientId === viewerId && conversation.requestStatus !== "accepted"));
  if (visible.length === 0) {
    return page.paginated
      ? { conversations: [], hasMore, nextOffset: hasMore ? page.offset + page.limit : null }
      : [];
  }
  const convIds = visible.map(({ conversation }) => conversation.id);

  const [allParticipants, blockedIds, lastMessages] = await Promise.all([
    db.select().from(conversationParticipantsTable)
      .where(inArray(conversationParticipantsTable.conversationId, convIds)),
    getBlockedByUser(viewerId),
    (async () => {
      const result: any = await db.execute(sql`
        SELECT DISTINCT ON (conversation_id)
          id, conversation_id AS "conversationId", sender_id AS "senderId",
          CASE WHEN deleted_at IS NULL THEN content ELSE '' END AS content,
          deleted_at AS "deletedAt",
          created_at AS "createdAt", delivered_at AS "deliveredAt", seen_at AS "seenAt"
        FROM messages
        WHERE conversation_id IN (${sql.join(convIds.map((id) => sql`${id}`), sql`, `)})
        ORDER BY conversation_id, id DESC
      `);
      return (result.rows ?? result) as Array<Record<string, unknown>>;
    })(),
  ]);
  const participantsByConv = new Map<number, typeof allParticipants>();
  for (const participant of allParticipants) {
    const list = participantsByConv.get(participant.conversationId) ?? [];
    list.push(participant);
    participantsByConv.set(participant.conversationId, list);
  }
  // Blocked 1:1 threads are excluded entirely (and from unread totals).
  // getBlockedByUser covers viewer->other; other->viewer is checked via
  // each counterpart's list in one batch below.
  const counterpartIds = [...new Set(allParticipants.map((p) => p.userId).filter((id) => id !== viewerId))];
  const blockers = new Set<number>();
  await Promise.all(counterpartIds.map(async (id) => {
    if ((await getBlockedByUser(id)).includes(viewerId)) blockers.add(id);
  }));
  const blockedSet = new Set([...blockedIds, ...blockers]);

  const userIds = [...new Set([
    ...counterpartIds,
    ...lastMessages.map((m) => Number(m.senderId)),
  ])];
  const users = userIds.length
    ? await db.select(participantFields()).from(usersTable).where(inArray(usersTable.id, userIds))
    : [];
  const userById = new Map(users.map((u) => [u.id, u]));
  const lastByConv = new Map(lastMessages.map((m) => [Number(m.conversationId), m]));

  const result: Array<Record<string, unknown>> = [];
  for (const { conversation: conv, unreadCount } of visible) {
    const participants = participantsByConv.get(conv.id) ?? [];
    const others = participants.filter((p) => p.userId !== viewerId);
    if (!conv.isGroup && others.some((p) => blockedSet.has(p.userId))) continue;
    const last = lastByConv.get(conv.id);
    const contextCard = participants.length === 2 && others[0]
      ? await getVisibleContext(
        conv.contextType && conv.contextId ? { type: conv.contextType as ConversationContext["type"], id: conv.contextId } : null,
        viewerId,
        others[0].userId,
      )
      : null;
    result.push({
      ...conv,
      // Do not ship the raw context type/id when the card itself is
      // hidden (flag off / not visible to both participants).
      contextType: contextCard?.type ?? null,
      contextId: contextCard?.id ?? null,
      participants: others
        .map((p) => userById.get(p.userId))
        .filter((u): u is NonNullable<typeof u> => Boolean(u) && !u!.isDeleted),
      lastMessage: last ? { ...last, sender: userById.get(Number(last.senderId)) ?? null } : null,
      unreadCount,
      contextCard,
    });
  }
  return page.paginated
    ? { conversations: result, hasMore, nextOffset: hasMore ? page.offset + page.limit : null }
    : result;
}

export async function getMessageRequests(viewerId: number) {
  const pending = await db
    .select()
    .from(conversationsTable)
    .where(and(
      eq(conversationsTable.requestRecipientId, viewerId),
      eq(conversationsTable.requestStatus, "pending_request"),
    ));

  const requests = await Promise.all(pending.map(async conv => {
    const participants = await db
      .select()
      .from(conversationParticipantsTable)
      .where(eq(conversationParticipantsTable.conversationId, conv.id));
    const requesterId = participants.find(participant => participant.userId !== viewerId)?.userId;
    if (!requesterId) return null;
    if (await isBlockedBetween(viewerId, requesterId)) return null;
    const requester = await getUserWithCounts(requesterId, viewerId);
    const [lastMessage] = await db
      .select({ createdAt: messagesTable.createdAt })
      .from(messagesTable)
      .where(eq(messagesTable.conversationId, conv.id))
      .orderBy(desc(messagesTable.createdAt))
      .limit(1);
    const otherUserId = participants.find(participant => participant.userId !== viewerId)?.userId;
    return {
      id: conv.id,
      requester,
      createdAt: conv.createdAt,
      lastMessageAt: lastMessage?.createdAt ?? conv.createdAt,
      contextCard: otherUserId
        ? await getVisibleContext(
          conv.contextType && conv.contextId ? { type: conv.contextType as ConversationContext["type"], id: conv.contextId } : null,
          viewerId,
          otherUserId,
        )
        : null,
    };
  }));
  return requests
    .filter((request): request is NonNullable<typeof request> => request !== null)
    .sort((a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime());
}

async function getRequestRecipientId(senderId: number, recipientId: number) {
  const [recipient] = await db
    .select({ allowMessagesFromAnyone: usersTable.allowMessagesFromAnyone })
    .from(usersTable)
    .where(eq(usersTable.id, recipientId));
  if (!recipient) return null;

  const [followsSender] = await db
    .select({ id: followsTable.followerId })
    .from(followsTable)
    .where(and(
      eq(followsTable.followerId, recipientId),
      eq(followsTable.followingId, senderId),
    ));
  return shouldRequireMessageRequest(recipient.allowMessagesFromAnyone, Boolean(followsSender)) ? recipientId : null;
}

export async function startConversation(viewerId: number, targetUserId: number, context?: ConversationContext) {
  if (viewerId === targetUserId) throw new Error("Forbidden");
  const [target] = await db.select({
    id: usersTable.id, isDeleted: usersTable.isDeleted, isBanned: usersTable.isBanned,
    bannedUntil: usersTable.bannedUntil, profileVisibility: usersTable.profileVisibility,
    isOfficialAccount: usersTable.isOfficialAccount,
  }).from(usersTable).where(eq(usersTable.id, targetUserId));
  if (!target || target.isDeleted) throw new Error("Not found");
  const { getAccountBanStatus } = await import("../../lib/accountRestriction");
  const ban = getAccountBanStatus(target.isBanned, target.bannedUntil);
  if (ban?.kind === "permanent" || ban?.kind === "temporary") throw new Error("Not found");
  if (await isBlockedBetween(viewerId, targetUserId)) throw new Error("Forbidden");
  // Private-profile DM start: a profile the viewer cannot see cannot be
  // cold-messaged either (official account exempt). Existing threads are
  // still reachable below via the pair-key lookup when already accepted.
  const pairKey = directPairKey(viewerId, targetUserId);
  const existingRows = await db.select().from(conversationsTable)
    .where(and(eq(conversationsTable.directPairKey, pairKey), eq(conversationsTable.isGroup, false)))
    .orderBy(desc(conversationsTable.updatedAt));
  let existing = existingRows[0] ?? null;
  if (!existing) {
    // Legacy threads created before direct_pair_key: find via participants.
    const mine = await db.select({ conversationId: conversationParticipantsTable.conversationId })
      .from(conversationParticipantsTable).where(eq(conversationParticipantsTable.userId, viewerId));
    if (mine.length) {
      const theirs = await db.select({ conversationId: conversationParticipantsTable.conversationId })
        .from(conversationParticipantsTable)
        .where(and(eq(conversationParticipantsTable.userId, targetUserId),
          inArray(conversationParticipantsTable.conversationId, mine.map((m) => m.conversationId))));
      for (const row of theirs) {
        const [conv] = await db.select().from(conversationsTable)
          .where(and(eq(conversationsTable.id, row.conversationId), eq(conversationsTable.isGroup, false)));
        if (!conv) continue;
        const participants = await db.select({ userId: conversationParticipantsTable.userId })
          .from(conversationParticipantsTable).where(eq(conversationParticipantsTable.conversationId, conv.id));
        if (participants.length === 2) {
          await db.update(conversationsTable).set({ directPairKey: pairKey })
            .where(eq(conversationsTable.id, conv.id));
          existing = { ...conv, directPairKey: pairKey };
          break;
        }
      }
    }
  }
  const contextCard = context ? await getVisibleContext(context, viewerId, targetUserId) : null;
  if (context && !contextCard) throw new Error("Not found");

  if (existing) {
    // Declined request reopen: if the recipient who declined now initiates,
    // the thread reopens as accepted. The original requester re-starting
    // a declined thread stays declined (no nagging loop).
    if (existing.requestStatus === "declined" && existing.requestRecipientId === viewerId) {
      const [reopened] = await db.update(conversationsTable)
        .set({ requestStatus: "accepted", requestRecipientId: null, updatedAt: new Date() })
        .where(eq(conversationsTable.id, existing.id)).returning();
      existing = reopened;
    }
    if (context && !existing.contextId) {
      await db.update(conversationsTable).set({
        contextType: context.type, contextId: context.id, updatedAt: new Date(),
      }).where(eq(conversationsTable.id, existing.id));
    }
    return {
      conversationId: existing.id,
      existing: true,
      requestStatus: existing.requestStatus,
      requestRecipientId: existing.requestRecipientId,
    };
  }

  if (!target.isOfficialAccount && !(await canViewProfile(target, viewerId))) {
    throw new Error("Forbidden");
  }
  const requestRecipientId = await getRequestRecipientId(viewerId, targetUserId);
  if (requestRecipientId) {
    // New-account guard: cap unanswered outgoing requests by account age.
    const [me] = await db.select({ createdAt: usersTable.createdAt })
      .from(usersTable).where(eq(usersTable.id, viewerId));
    const ageMs = me ? Date.now() - new Date(me.createdAt).getTime() : Number.MAX_SAFE_INTEGER;
    const pending = await db.select({ id: conversationsTable.id }).from(conversationsTable)
      .innerJoin(conversationParticipantsTable, eq(conversationParticipantsTable.conversationId, conversationsTable.id))
      .where(and(
        eq(conversationParticipantsTable.userId, viewerId),
        eq(conversationsTable.requestStatus, "pending_request"),
        ne(conversationsTable.requestRecipientId, viewerId),
      ));
    if (pending.length >= pendingRequestLimit(ageMs)) throw new Error("RateLimited");
  }
  const [newConv] = await db.insert(conversationsTable).values({
    isGroup: false,
    directPairKey: pairKey,
    requestStatus: requestRecipientId ? "pending_request" : "accepted",
    requestRecipientId,
    contextType: contextCard?.type ?? null,
    contextId: contextCard?.id ?? null,
  }).returning();
  await db.insert(conversationParticipantsTable).values([
    { conversationId: newConv.id, userId: viewerId, unreadCount: 0 },
    { conversationId: newConv.id, userId: targetUserId, unreadCount: 0 },
  ]);
  return {
    conversationId: newConv.id,
    existing: false,
    requestStatus: newConv.requestStatus,
    requestRecipientId: newConv.requestRecipientId,
  };
}

export async function getConversationMessages(
  convId: number,
  viewerId: number,
  opts: { before?: unknown; limit?: unknown } = {},
) {
  const participation = await db.select().from(conversationParticipantsTable)
    .where(and(eq(conversationParticipantsTable.conversationId, convId),
      eq(conversationParticipantsTable.userId, viewerId)));
  if (participation.length === 0) throw new Error("Forbidden");
  const [conversation] = await db.select().from(conversationsTable)
    .where(eq(conversationsTable.id, convId));
  if (conversation?.requestRecipientId === viewerId && conversation.requestStatus !== "accepted") {
    throw new Error("RequestPending");
  }
  if (conversation && await hasBlockedConversationParticipant(viewerId, convId, conversation.isGroup)) {
    throw new Error("Forbidden");
  }
  const paginated = opts.before !== undefined || opts.limit !== undefined;
  const limit = paginated ? clampPageLimit(opts.limit, 50, 100) : 200;
  const before = parseMessageCursor(opts.before);
  // Fetch limit+1 to know whether older history exists (load-older).
  const recent = await db.select().from(messagesTable)
    .where(and(eq(messagesTable.conversationId, convId),
      ...(before ? [lt(messagesTable.id, before)] : [])))
    .orderBy(desc(messagesTable.id))
    .limit(limit + 1);
  const hasMore = recent.length > limit;
  const page = (hasMore ? recent.slice(0, limit) : recent).reverse();
  const senderIds = [...new Set(page.map((m) => m.senderId))];
  const senders = senderIds.length
    ? await db.select(participantFields()).from(usersTable).where(inArray(usersTable.id, senderIds))
    : [];
  const senderById = new Map(senders.map((u) => [u.id, u]));
  const reactionRows = page.length
    ? await db.select().from(messageReactionsTable)
        .where(inArray(messageReactionsTable.messageId, page.map((m) => m.id)))
    : [];
  const reactionsByMessage = new Map<number, Array<{ userId: number; reaction: string }>>();
  for (const row of reactionRows) {
    reactionsByMessage.set(row.messageId, [
      ...(reactionsByMessage.get(row.messageId) ?? []),
      { userId: row.userId, reaction: row.reaction },
    ]);
  }
  const enriched = page.map((m) => ({
    ...m,
    // Soft-deleted: content stays in the DB for evidence, never ships.
    content: m.deletedAt ? "" : m.content,
    sender: senderById.get(m.senderId) ?? null,
    reactions: reactionsByMessage.get(m.id) ?? [],
  }));
  if (!before) {
    // Opening the latest page clears unread; loading older pages does not
    // (and mark-seen remains the explicit, idempotent seen signal).
    await db.update(conversationParticipantsTable).set({ unreadCount: 0 })
      .where(and(eq(conversationParticipantsTable.conversationId, convId),
        eq(conversationParticipantsTable.userId, viewerId)));
  }
  if (!paginated) return enriched;
  return {
    messages: enriched,
    hasMore,
    nextCursor: hasMore && enriched.length ? enriched[0].id : null,
  };
}

export async function getUnreadMessageCount(userId: number): Promise<number> {
  const rows = await db
    .select({
      conversationId: conversationParticipantsTable.conversationId,
      unreadCount: conversationParticipantsTable.unreadCount,
      isGroup: conversationsTable.isGroup,
    })
    .from(conversationParticipantsTable)
    .innerJoin(conversationsTable, eq(conversationsTable.id, conversationParticipantsTable.conversationId))
    .where(and(
      eq(conversationParticipantsTable.userId, userId),
      eq(conversationsTable.requestStatus, "accepted"),
    ));
  const withUnread = rows.filter((r) => (Number(r.unreadCount) || 0) > 0);
  if (withUnread.length === 0) return 0;
  const [mutedIds, blockedIds] = await Promise.all([getMutedByUser(userId), getBlockedByUser(userId)]);
  const suppressed = new Set([...mutedIds, ...blockedIds]);
  const directIds = withUnread.filter((r) => !r.isGroup).map((r) => r.conversationId);
  const others = directIds.length
    ? await db.select({ conversationId: conversationParticipantsTable.conversationId, userId: conversationParticipantsTable.userId })
      .from(conversationParticipantsTable)
      .where(and(inArray(conversationParticipantsTable.conversationId, directIds),
        ne(conversationParticipantsTable.userId, userId)))
    : [];
  const suppressedConvs = new Set(others.filter((o) => suppressed.has(o.userId)).map((o) => o.conversationId));
  // Also exclude threads where the counterpart blocked the viewer.
  await Promise.all([...new Set(others.map((o) => o.userId))].map(async (otherId) => {
    if ((await getBlockedByUser(otherId)).includes(userId)) {
      for (const o of others) if (o.userId === otherId) suppressedConvs.add(o.conversationId);
    }
  }));
  return withUnread.reduce((sum, r) =>
    suppressedConvs.has(r.conversationId) ? sum : sum + (Number(r.unreadCount) || 0), 0);
}

export async function markConversationSeen(convId: number, viewerId: number) {
  const participation = await db
    .select()
    .from(conversationParticipantsTable)
    .where(
      and(
        eq(conversationParticipantsTable.conversationId, convId),
        eq(conversationParticipantsTable.userId, viewerId)
      )
    );

  if (participation.length === 0) throw new Error("Forbidden");
  const [conversation] = await db
    .select()
    .from(conversationsTable)
    .where(eq(conversationsTable.id, convId));
  if (
    conversation?.requestRecipientId === viewerId
    && conversation.requestStatus !== "accepted"
  ) throw new Error("RequestPending");
  if (conversation && await hasBlockedConversationParticipant(viewerId, convId, conversation.isGroup)) throw new Error("Forbidden");

  const now = new Date();

  const updatedMessages = await db
    .update(messagesTable)
    .set({ seenAt: now })
    .where(
      and(
        eq(messagesTable.conversationId, convId),
        ne(messagesTable.senderId, viewerId),
        isNull(messagesTable.seenAt)
      )
    )
    .returning({ id: messagesTable.id, senderId: messagesTable.senderId, seenAt: messagesTable.seenAt });

  await db
    .update(conversationParticipantsTable)
    .set({ unreadCount: 0 })
    .where(
      and(
        eq(conversationParticipantsTable.conversationId, convId),
        eq(conversationParticipantsTable.userId, viewerId)
      )
    );

  const otherParticipants = await db
    .select({ userId: conversationParticipantsTable.userId })
    .from(conversationParticipantsTable)
    .where(
      and(
        eq(conversationParticipantsTable.conversationId, convId),
        ne(conversationParticipantsTable.userId, viewerId)
      )
    );

  for (const p of otherParticipants) {
    emitToUser(p.userId, "messages:seen", {
      conversationId: convId,
      seenAt: now.toISOString(),
      messageIds: updatedMessages.map(m => m.id),
    });
  }

  return { conversationId: convId, seenAt: now.toISOString(), updatedCount: updatedMessages.length };
}

/**
 * Rewrite references to the sender's own uploads to the authenticated
 * /api/file/<id> form and reclassify them as private "message" files, so
 * a DM attachment can never stay a public CDN URL even if it was uploaded
 * under another category. Other users' file ids are left untouched (the
 * download route will refuse them for the recipient).
 */
async function normalizeMessageAttachments(content: string, senderId: number): Promise<string> {
  const ids = [...new Set([...content.matchAll(/\/api\/file\/(\d+)/g)].map((m) => Number(m[1])))];
  const urls = [...new Set([...content.matchAll(/https?:\/\/[^\s<>]+/g)].map((m) => m[0]))];
  let result = content;
  if (ids.length) {
    const rows = await db.select({ id: uploadedFilesTable.id, category: uploadedFilesTable.category })
      .from(uploadedFilesTable)
      .where(and(inArray(uploadedFilesTable.id, ids), eq(uploadedFilesTable.ownerId, senderId)));
    const ownIds = rows.filter((r) => r.category !== "support" && r.category !== "moderation").map((r) => r.id);
    if (ownIds.length) {
      await db.update(uploadedFilesTable).set({ category: "message" })
        .where(inArray(uploadedFilesTable.id, ownIds));
    }
  }
  if (urls.length) {
    const rows = await db.select({ id: uploadedFilesTable.id, storagePath: uploadedFilesTable.storagePath, category: uploadedFilesTable.category })
      .from(uploadedFilesTable)
      .where(and(inArray(uploadedFilesTable.storagePath, urls), eq(uploadedFilesTable.ownerId, senderId)));
    for (const row of rows) {
      if (row.category === "support" || row.category === "moderation") continue;
      await db.update(uploadedFilesTable).set({ category: "message" })
        .where(eq(uploadedFilesTable.id, row.id));
      result = result.split(row.storagePath).join(`/api/file/${row.id}`);
    }
  }
  return result;
}

export async function sendMessage(
  viewerId: number,
  data: { conversationId?: number; recipientId?: number; content: string; clientMessageId?: string },
) {
  const validated = validateMessageContent(data.content);
  if (!validated.ok) throw new Error("InvalidContent");
  const content = await normalizeMessageAttachments(validated.content, viewerId);
  const clientMessageId = typeof data.clientMessageId === "string" && data.clientMessageId.trim()
    ? data.clientMessageId.trim().slice(0, 128)
    : null;
  let convId = data.conversationId;
  if (!convId && data.recipientId) {
    const conversation = await startConversation(viewerId, data.recipientId);
    convId = conversation.conversationId;
  }
  if (!convId) throw new Error("Forbidden");

  const participants = await db.select().from(conversationParticipantsTable)
    .where(eq(conversationParticipantsTable.conversationId, convId));
  if (!participants.some((participant) => participant.userId === viewerId)) throw new Error("Forbidden");
  let [conversation] = await db.select().from(conversationsTable)
    .where(eq(conversationsTable.id, convId));
  if (!conversation) throw new Error("Forbidden");

  // Idempotent retry: return the original instead of duplicating (and
  // without bumping unread a second time).
  if (clientMessageId) {
    const [existing] = await db.select().from(messagesTable)
      .where(and(eq(messagesTable.conversationId, convId),
        eq(messagesTable.senderId, viewerId),
        eq(messagesTable.clientMessageId, clientMessageId)))
      .limit(1);
    if (existing) {
      const [sender] = await db.select(participantFields()).from(usersTable)
        .where(eq(usersTable.id, viewerId));
      return { ...existing, sender: sender ?? null, duplicate: true };
    }
  }

  if (!conversation.isGroup) {
    for (const participant of participants.filter((entry) => entry.userId !== viewerId)) {
      if (await isBlockedBetween(viewerId, participant.userId)) throw new Error("Forbidden");
      const [other] = await db.select({
        isDeleted: usersTable.isDeleted, isBanned: usersTable.isBanned, bannedUntil: usersTable.bannedUntil,
      }).from(usersTable).where(eq(usersTable.id, participant.userId));
      if (!other || other.isDeleted) throw new Error("Not found");
      const { getAccountBanStatus } = await import("../../lib/accountRestriction");
      const ban = getAccountBanStatus(other.isBanned, other.bannedUntil);
      if (ban?.kind === "permanent" || ban?.kind === "temporary") throw new Error("Not found");
    }
  }

  const [existingMessage] = await db.select({ id: messagesTable.id }).from(messagesTable)
    .where(eq(messagesTable.conversationId, convId)).limit(1);
  if (!conversation.isGroup && conversation.requestStatus === "accepted"
    && !existingMessage && participants.length === 2) {
    const recipientId = participants.find((participant) => participant.userId !== viewerId)?.userId;
    if (recipientId) {
      const requestRecipientId = await getRequestRecipientId(viewerId, recipientId);
      if (requestRecipientId) {
        [conversation] = await db.update(conversationsTable)
          .set({ requestStatus: "pending_request", requestRecipientId, updatedAt: new Date() })
          .where(eq(conversationsTable.id, convId)).returning();
      }
    }
  }
  // Declined thread: the recipient who declined may reopen by writing;
  // the original requester may not.
  if (conversation.requestStatus === "declined" && conversation.requestRecipientId === viewerId) {
    [conversation] = await db.update(conversationsTable)
      .set({ requestStatus: "accepted", requestRecipientId: null, updatedAt: new Date() })
      .where(eq(conversationsTable.id, convId)).returning();
  }
  if (conversation.requestStatus === "declined"
    || (conversation.requestStatus === "pending_request" && conversation.requestRecipientId === viewerId)) {
    throw new Error("RequestPending");
  }
  if (conversation.requestStatus === "pending_request" && existingMessage) {
    throw new Error("RequestPending");
  }

  let message: typeof messagesTable.$inferSelect;
  try {
    [message] = await db.insert(messagesTable).values({
      conversationId: convId,
      senderId: viewerId,
      content,
      clientMessageId,
      deliveredAt: new Date(),
    }).returning();
  } catch (error) {
    // Concurrent duplicate (same clientMessageId) lost the race: return
    // the winner rather than erroring the retry.
    if (clientMessageId) {
      const [existing] = await db.select().from(messagesTable)
        .where(and(eq(messagesTable.conversationId, convId),
          eq(messagesTable.senderId, viewerId),
          eq(messagesTable.clientMessageId, clientMessageId))).limit(1);
      if (existing) {
        const [sender] = await db.select(participantFields()).from(usersTable)
          .where(eq(usersTable.id, viewerId));
        return { ...existing, sender: sender ?? null, duplicate: true };
      }
    }
    throw error;
  }

  // Atomic unread increment (was read-modify-write on stale counts, which
  // lost increments under concurrent sends). Muted senders do not raise
  // the recipient's unread badge.
  const others = participants.filter((p) => p.userId !== viewerId);
  await Promise.all(others.map(async (p) => {
    const muted = await getMutedByUser(p.userId);
    if (muted.includes(viewerId)) return;
    await db.update(conversationParticipantsTable)
      .set({ unreadCount: sql`${conversationParticipantsTable.unreadCount} + 1` })
      .where(eq(conversationParticipantsTable.id, p.id));
  }));
  await db.update(conversationsTable).set({ updatedAt: new Date() })
    .where(eq(conversationsTable.id, convId));

  const [sender] = await db.select(participantFields()).from(usersTable)
    .where(eq(usersTable.id, viewerId));
  const enrichedMessage = { ...message, sender: sender ?? null };
  const pendingRecipientId = conversation.requestStatus === "pending_request"
    ? conversation.requestRecipientId
    : null;
  if (pendingRecipientId) {
    emitToUser(viewerId, "message:receive", enrichedMessage);
    emitToUser(pendingRecipientId, "message:request", { conversationId: convId });
  } else {
    emitToConversation(convId, "message:receive", enrichedMessage);
  }

  for (const p of others) {
    const muted = (await getMutedByUser(p.userId)).includes(viewerId);
    if (!muted && p.userId !== pendingRecipientId) {
      const [recipient] = await db.select({ notificationPrefs: usersTable.notificationPrefs })
        .from(usersTable).where(eq(usersTable.id, p.userId));
      // Honour the in-app message preference for the toast event; the
      // message itself still arrives via message:receive / inbox.
      if (resolveNotificationPrefs(recipient?.notificationPrefs, "message").inApp) {
        emitToUser(p.userId, "notification:new", {
          type: "message",
          conversationId: convId,
          sender,
          message: content.substring(0, 80),
        });
      }
    }
    if (!muted) {
      const { sendPushIfEnabled } = await import("../notifications/notification.service");
      void sendPushIfEnabled(p.userId, "message", {
        title: sender?.displayName || sender?.username || "New message",
        body: p.userId === pendingRecipientId ? "sent you a message request" : content.substring(0, 120),
        url: `/messages?conv=${convId}`,
      });
    }
  }
  return enrichedMessage;
}

export async function sendAdminMessage(targetUserId: number, content: string) {
  const [target] = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(and(eq(usersTable.id, targetUserId), eq(usersTable.isDeleted, false)))
    .limit(1);
  if (!target) throw new Error("User not found");

  const officialAccountId = await getOfficialSystemAccountId();
  if (officialAccountId === targetUserId) throw new Error("Cannot message the official system account");

  const conversation = await startConversation(officialAccountId, targetUserId);
  const message = await sendMessage(officialAccountId, { conversationId: conversation.conversationId, content });
  return { conversationId: conversation.conversationId, message };
}

async function requireConversationParticipant(conversationId: number, userId: number) {
  const participants = await db.select().from(conversationParticipantsTable)
    .where(eq(conversationParticipantsTable.conversationId, conversationId));
  if (!participants.some((participant) => participant.userId === userId)) throw new Error("Forbidden");
  const [conversation] = await db.select().from(conversationsTable)
    .where(eq(conversationsTable.id, conversationId));
  if (conversation?.requestStatus !== "accepted") throw new Error("RequestPending");
  if (conversation && await hasBlockedConversationParticipant(userId, conversationId, conversation.isGroup)) throw new Error("Forbidden");
  return participants;
}

export async function respondToMessageRequest(conversationId: number, recipientId: number, action: "accept" | "decline") {
  const participants = await db.select({ userId: conversationParticipantsTable.userId })
    .from(conversationParticipantsTable).where(eq(conversationParticipantsTable.conversationId, conversationId));
  const requesterId = participants.find((participant) => participant.userId !== recipientId)?.userId;
  if (!requesterId || await isBlockedBetween(recipientId, requesterId)) throw new Error("Forbidden");
  const nextStatus = action === "accept" ? "accepted" : "declined";
  const [updated] = await db
    .update(conversationsTable)
    .set({ requestStatus: nextStatus, updatedAt: new Date() })
    .where(and(
      eq(conversationsTable.id, conversationId),
      eq(conversationsTable.requestRecipientId, recipientId),
      eq(conversationsTable.requestStatus, "pending_request"),
    ))
    .returning({ id: conversationsTable.id, requestStatus: conversationsTable.requestStatus });
  if (!updated) throw new Error("Not found");

  if (action === "accept") {
    for (const participant of participants) {
      emitToUser(participant.userId, "message:request-updated", { conversationId, requestStatus: nextStatus });
    }
  }
  return updated;
}

export async function getPaymentProposals(conversationId: number, viewerId: number) {
  await requireConversationParticipant(conversationId, viewerId);
  return db.select().from(paymentProposalsTable)
    .where(eq(paymentProposalsTable.conversationId, conversationId))
    .orderBy(paymentProposalsTable.createdAt);
}

export async function createPaymentProposal(data: {
  conversationId: number;
  proposerId: number;
  amount: number;
  currency: string;
  note?: string;
}) {
  const validated = validatePaymentProposal(data.amount, data.currency);
  if (!validated.ok) throw new Error(`InvalidProposal:${validated.error}`);
  const participants = await requireConversationParticipant(data.conversationId, data.proposerId);
  const [proposal] = await db.insert(paymentProposalsTable).values({
    conversationId: data.conversationId,
    proposerId: data.proposerId,
    amount: validated.amount,
    currency: validated.currency,
    note: data.note?.trim().slice(0, 1000) || null,
    status: "proposed",
  }).returning();
  return { proposal, recipientIds: participants.filter((participant) => participant.userId !== data.proposerId).map((participant) => participant.userId) };
}

export async function updatePaymentProposal(
  proposalId: number,
  viewerId: number,
  status: "accepted" | "rejected",
  conversationId?: number,
) {
  const [proposal] = await db.select().from(paymentProposalsTable)
    .where(eq(paymentProposalsTable.id, proposalId));
  // conversationId in the URL must match the proposal's conversation.
  if (!proposal || (conversationId !== undefined && proposal.conversationId !== conversationId)) {
    throw new Error("Not found");
  }
  await requireConversationParticipant(proposal.conversationId, viewerId);
  if (!canTransitionPaymentProposal({
    currentStatus: proposal.status, nextStatus: status,
    proposerId: proposal.proposerId, actorId: viewerId,
  })) {
    throw new Error(proposal.proposerId === viewerId ? "Forbidden" : "InvalidTransition");
  }
  const [updated] = await db.update(paymentProposalsTable).set({ status })
    .where(and(eq(paymentProposalsTable.id, proposalId),
      eq(paymentProposalsTable.status, "proposed"),
      ne(paymentProposalsTable.proposerId, viewerId)))
    .returning();
  if (!updated) throw new Error("InvalidTransition");
  emitToConversation(proposal.conversationId, "payment:proposal-updated", updated);
  return updated;
}

/* ── Message actions: edit / soft-delete / react (0082) ─────────────────── */

async function loadParticipantMessage(conversationId: number, messageId: number, viewerId: number) {
  const participation = await db.select().from(conversationParticipantsTable)
    .where(and(eq(conversationParticipantsTable.conversationId, conversationId),
      eq(conversationParticipantsTable.userId, viewerId)));
  if (participation.length === 0) throw new Error("Forbidden");
  const [conversation] = await db.select().from(conversationsTable)
    .where(eq(conversationsTable.id, conversationId));
  if (conversation?.requestRecipientId === viewerId && conversation.requestStatus !== "accepted") {
    throw new Error("RequestPending");
  }
  if (conversation && await hasBlockedConversationParticipant(viewerId, conversationId, conversation.isGroup)) {
    throw new Error("Forbidden");
  }
  const [message] = await db.select().from(messagesTable)
    .where(and(eq(messagesTable.id, messageId), eq(messagesTable.conversationId, conversationId)));
  if (!message) throw new Error("Not found");
  return message;
}

function publicMessage(message: typeof messagesTable.$inferSelect) {
  return { ...message, content: message.deletedAt ? "" : message.content };
}

export async function editMessage(
  conversationId: number,
  messageId: number,
  viewerId: number,
  content: unknown,
) {
  const validated = validateMessageContent(content);
  if (!validated.ok) throw new Error("InvalidContent");
  const message = await loadParticipantMessage(conversationId, messageId, viewerId);
  if (!canModifyOwnMessage({ senderId: message.senderId, actorId: viewerId, deletedAt: message.deletedAt })) {
    throw new Error("Forbidden");
  }
  // 15-minute edit window, enforced here on the server (the UI hiding
  // Edit is only a courtesy). The createdAt cutoff is repeated in the
  // UPDATE so a request racing the boundary cannot slip past it.
  const now = Date.now();
  if (!isWithinMessageEditWindow(message.createdAt, now)) {
    throw new Error("EditWindowExpired");
  }
  const [updated] = await db.update(messagesTable)
    .set({ content: validated.content, editedAt: new Date(now) })
    .where(and(
      eq(messagesTable.id, messageId),
      isNull(messagesTable.deletedAt),
      gte(messagesTable.createdAt, new Date(now - MESSAGE_EDIT_WINDOW_MS)),
    ))
    .returning();
  if (!updated) {
    throw new Error(isWithinMessageEditWindow(message.createdAt) ? "Not found" : "EditWindowExpired");
  }
  emitToConversation(conversationId, "message:updated", publicMessage(updated));
  return publicMessage(updated);
}

export async function deleteMessage(conversationId: number, messageId: number, viewerId: number) {
  const message = await loadParticipantMessage(conversationId, messageId, viewerId);
  if (!canModifyOwnMessage({ senderId: message.senderId, actorId: viewerId, deletedAt: message.deletedAt })) {
    throw new Error("Forbidden");
  }
  const [updated] = await db.update(messagesTable)
    .set({ deletedAt: new Date() })
    .where(and(eq(messagesTable.id, messageId), isNull(messagesTable.deletedAt)))
    .returning();
  if (!updated) throw new Error("Not found");
  const shaped = publicMessage(updated);
  emitToConversation(conversationId, "message:updated", shaped);
  return shaped;
}

/** Toggle one reaction kind for the viewer on a message. */
export async function toggleMessageReaction(
  conversationId: number,
  messageId: number,
  viewerId: number,
  reaction: unknown,
) {
  const kind = validateMessageReaction(reaction ?? "heart");
  if (!kind) throw new Error("InvalidReaction");
  const message = await loadParticipantMessage(conversationId, messageId, viewerId);
  if (message.deletedAt) throw new Error("Not found");
  const [existing] = await db.select({ id: messageReactionsTable.id })
    .from(messageReactionsTable)
    .where(and(
      eq(messageReactionsTable.messageId, messageId),
      eq(messageReactionsTable.userId, viewerId),
      eq(messageReactionsTable.reaction, kind),
    ));
  if (existing) {
    await db.delete(messageReactionsTable).where(eq(messageReactionsTable.id, existing.id));
  } else {
    await db.insert(messageReactionsTable)
      .values({ messageId, userId: viewerId, reaction: kind })
      .onConflictDoNothing({
        target: [
          messageReactionsTable.messageId,
          messageReactionsTable.userId,
          messageReactionsTable.reaction,
        ],
      });
  }
  const reactions = await db.select({
    userId: messageReactionsTable.userId,
    reaction: messageReactionsTable.reaction,
  }).from(messageReactionsTable)
    .where(eq(messageReactionsTable.messageId, messageId));
  const result = { messageId, conversationId, reactions, reacted: !existing };
  emitToConversation(conversationId, "message:reaction", result);
  return result;
}
