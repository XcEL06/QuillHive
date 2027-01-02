import { db } from "@workspace/db";
import { collaborationRequestsTable, collaborationRoomsTable, conversationsTable, opportunityApplicationsTable, jobsTable, usersTable } from "@workspace/db/schema";
import { eq, and, or, desc, inArray } from "drizzle-orm";
import { getUserWithCounts, getUsersWithCounts } from "../profiles/profile.service";
import { startConversation, sendMessage } from "../messaging/messaging.service";
import { canAccessOpportunityWorkspace } from "../creator-economy/opportunityWorkflow";
import { isBlockedBetween } from "../safety/blocks.service";
import {
  collaborationRoomMembersTable,
  collaborationRoomMessagesTable,
  collaborationRoomTasksTable,
} from "@workspace/db/schema";
import { asc, count, lt } from "drizzle-orm";
import {
  ROOM_MEMBER_CAP,
  ROOM_TASK_CAP,
  clampRoomMessageLimit,
  decideRoomAccess,
  resolveTaskStatus,
  roomNotificationRecipients,
  validateRoomMessage,
  validateRoomTaskTitle,
  collaborationRoomTitle,
} from "./roomActivity.logic";

export async function sendCollaborationRequest(
  senderId: number,
  receiverId: number,
  message: string
) {
  if (senderId === receiverId) throw new Error("Forbidden");
  if (!message?.trim() || message.trim().length > 2_000) throw new Error("InvalidContent");
  message = message.trim();
  const [receiverRow] = await db.select({ id: usersTable.id, isDeleted: usersTable.isDeleted, isBanned: usersTable.isBanned })
    .from(usersTable).where(eq(usersTable.id, receiverId));
  if (!receiverRow || receiverRow.isDeleted || receiverRow.isBanned) throw new Error("Not found");
  if (await isBlockedBetween(senderId, receiverId)) throw new Error("Forbidden");
  const existing = await db
    .select()
    .from(collaborationRequestsTable)
    .where(
      and(
        eq(collaborationRequestsTable.senderId, senderId),
        eq(collaborationRequestsTable.receiverId, receiverId),
        eq(collaborationRequestsTable.status, "pending")
      )
    );

  if (existing.length > 0) {
    return { request: existing[0], duplicate: true };
  }

  const [request] = await db
    .insert(collaborationRequestsTable)
    .values({ senderId, receiverId, message, status: "pending" })
    .returning();

  const sender = await getUserWithCounts(senderId, null);
  const receiver = await getUserWithCounts(receiverId, null);

  const { notify } = await import("../notifications/notification.service");
  await notify({
    userId: receiverId,
    actorId: senderId,
    type: "collaboration_request",
    message: "sent you a collaboration request",
    url: "/workspace?tab=collaborate",
  });

  return {
    request: { ...request, sender, receiver },
    duplicate: false,
  };
}

export async function getReceivedRequests(userId: number) {
  const requests = await db
    .select()
    .from(collaborationRequestsTable)
    .where(eq(collaborationRequestsTable.receiverId, userId))
    .orderBy(desc(collaborationRequestsTable.createdAt))
    .limit(100);
  const senders = await getUsersWithCounts(requests.map((r) => r.senderId), userId);
  const byId = new Map(senders.map((u: any) => [u.id, u]));
  return requests.map((r) => ({ ...r, sender: byId.get(r.senderId) ?? null }));
}

export async function getSentRequests(userId: number) {
  const requests = await db
    .select()
    .from(collaborationRequestsTable)
    .where(eq(collaborationRequestsTable.senderId, userId))
    .orderBy(desc(collaborationRequestsTable.createdAt))
    .limit(100);
  const receivers = await getUsersWithCounts(requests.map((r) => r.receiverId), userId);
  const byId = new Map(receivers.map((u: any) => [u.id, u]));
  return requests.map((r) => ({ ...r, receiver: byId.get(r.receiverId) ?? null }));
}

export async function updateRequestStatus(
  id: number,
  userId: number,
  status: "accepted" | "rejected"
) {
  const [request] = await db
    .select()
    .from(collaborationRequestsTable)
    .where(eq(collaborationRequestsTable.id, id));

  if (!request) return null;
  if (request.receiverId !== userId) throw new Error("Forbidden");
  if (request.status !== "pending") throw new Error("RequestResolved");
  if (status === "accepted" && await isBlockedBetween(request.senderId, request.receiverId)) {
    throw new Error("Forbidden");
  }

  let room: typeof collaborationRoomsTable.$inferSelect | null = null;
  const [updated] = await db
    .update(collaborationRequestsTable)
    .set({ status, updatedAt: new Date() })
    .where(and(eq(collaborationRequestsTable.id, id), eq(collaborationRequestsTable.status, "pending")))
    .returning();
  if (!updated) throw new Error("RequestResolved");

  if (status === "accepted") {
    // Accepting a collaboration request is consent to talk: if the DM
    // thread is a pending message request to the accepter, accept that
    // too. Previously startConversation under default privacy created a
    // pending request and the accepter's own message then threw
    // RequestPending, failing the whole accept.
    if (await isBlockedBetween(request.senderId, request.receiverId)) throw new Error("Forbidden");
    const { conversationId, requestStatus, requestRecipientId } =
      await startConversation(request.senderId, request.receiverId);
    if (requestStatus === "pending_request" && requestRecipientId === request.receiverId) {
      await db.update(conversationsTable)
        .set({ requestStatus: "accepted", requestRecipientId: null, updatedAt: new Date() })
        .where(eq(conversationsTable.id, conversationId));
    } else if (requestStatus === "declined" && requestRecipientId === request.receiverId) {
      await db.update(conversationsTable)
        .set({ requestStatus: "accepted", requestRecipientId: null, updatedAt: new Date() })
        .where(eq(conversationsTable.id, conversationId));
    }
    await sendMessage(request.receiverId, {
      conversationId,
      content: `I accepted your collaboration request! Let's connect.`,
    });
    // Accepting opens the shared room straight away (brief seeded from
    // the request message) instead of leaving both people to discover
    // the manual New room step. Idempotent on the unique request index;
    // a failure here must not undo the accept, manual creation remains.
    room = await ensureRoomForAcceptedRequest(updated).catch(() => null);
  }

  const { notify } = await import("../notifications/notification.service");
  await notify({
    userId: request.senderId,
    actorId: userId,
    type: status === "accepted" ? "collaboration_accepted" : "collaboration_declined",
    message: status === "accepted"
      ? "accepted your collaboration request. Your collaboration room is ready."
      : "declined your collaboration request",
    url: status === "accepted" ? "/workspace?tab=rooms" : "/workspace?tab=collaborate",
  });

  const sender = await getUserWithCounts(updated.senderId, userId);
  return { ...updated, sender, room };
}

async function ensureRoomForAcceptedRequest(
  request: typeof collaborationRequestsTable.$inferSelect,
) {
  const [existing] = await db.select().from(collaborationRoomsTable)
    .where(eq(collaborationRoomsTable.requestId, request.id));
  if (existing) return existing;
  const pair = await db.select({
    id: usersTable.id, username: usersTable.username, displayName: usersTable.displayName,
  }).from(usersTable)
    .where(inArray(usersTable.id, [request.senderId, request.receiverId]));
  const nameOf = (id: number) => {
    const user = pair.find((u) => u.id === id);
    return user?.displayName || user?.username || "Collaborator";
  };
  await db.insert(collaborationRoomsTable).values({
    requestId: request.id,
    createdById: request.receiverId,
    title: collaborationRoomTitle(nameOf(request.senderId), nameOf(request.receiverId)),
    brief: request.message,
    splitSuggestion: {},
  }).onConflictDoNothing({ target: collaborationRoomsTable.requestId });
  const [room] = await db.select().from(collaborationRoomsTable)
    .where(eq(collaborationRoomsTable.requestId, request.id));
  return room ?? null;
}

function canAccessRoom(roomRequest: { senderId: number; receiverId: number }, userId: number) {
  return roomRequest.senderId === userId || roomRequest.receiverId === userId;
}

export async function getRooms(userId: number) {
  const requests = await db
    .select()
    .from(collaborationRequestsTable)
    .where(and(or(eq(collaborationRequestsTable.senderId, userId), eq(collaborationRequestsTable.receiverId, userId)), eq(collaborationRequestsTable.status, "accepted")));
  const applications = await db.select({
    id: opportunityApplicationsTable.id,
    jobId: opportunityApplicationsTable.jobId,
    applicantId: opportunityApplicationsTable.applicantId,
    status: opportunityApplicationsTable.status,
    completedAt: opportunityApplicationsTable.completedAt,
    title: jobsTable.title,
    authorId: jobsTable.authorId,
  }).from(opportunityApplicationsTable)
    .innerJoin(jobsTable, eq(jobsTable.id, opportunityApplicationsTable.jobId))
    .where(and(
      or(eq(opportunityApplicationsTable.applicantId, userId), eq(jobsTable.authorId, userId)),
      inArray(opportunityApplicationsTable.status, ["accepted", "completed"]),
    ));
  const requestIds = requests.map(request => request.id);
  const applicationIds = applications.map(application => application.id);
  // Rooms the viewer was added to as an explicit member (0082) list too,
  // even when they are not part of the original pair.
  const explicitRoomIds = (await db.select({ roomId: collaborationRoomMembersTable.roomId })
    .from(collaborationRoomMembersTable)
    .where(eq(collaborationRoomMembersTable.userId, userId))).map((row) => row.roomId);
  if (requestIds.length === 0 && applicationIds.length === 0 && explicitRoomIds.length === 0) return [];

  const roomConditions = [
    ...(requestIds.length ? [inArray(collaborationRoomsTable.requestId, requestIds)] : []),
    ...(applicationIds.length ? [inArray(collaborationRoomsTable.opportunityApplicationId, applicationIds)] : []),
    ...(explicitRoomIds.length ? [inArray(collaborationRoomsTable.id, explicitRoomIds)] : []),
  ];
  const rooms = await db.select().from(collaborationRoomsTable)
    .where(and(or(...roomConditions), inArray(collaborationRoomsTable.status, ["active", "completed"])))
    .orderBy(desc(collaborationRoomsTable.updatedAt));
  const requestById = new Map(requests.map(request => [request.id, request]));
  const applicationById = new Map(applications.map(application => [application.id, application]));
  // Explicit-member rooms: the pair is not in the viewer's own request/
  // application lists, so fetch those rows just to name the members.
  const missingRequestIds = rooms
    .map((room) => room.requestId)
    .filter((id): id is number => id !== null && !requestById.has(id));
  if (missingRequestIds.length) {
    const pairRequests = await db.select().from(collaborationRequestsTable)
      .where(inArray(collaborationRequestsTable.id, missingRequestIds));
    for (const request of pairRequests) requestById.set(request.id, request);
  }
  const missingApplicationIds = rooms
    .map((room) => room.opportunityApplicationId)
    .filter((id): id is number => id !== null && !applicationById.has(id));
  if (missingApplicationIds.length) {
    const pairApplications = await db.select({
      id: opportunityApplicationsTable.id,
      jobId: opportunityApplicationsTable.jobId,
      applicantId: opportunityApplicationsTable.applicantId,
      status: opportunityApplicationsTable.status,
      completedAt: opportunityApplicationsTable.completedAt,
      title: jobsTable.title,
      authorId: jobsTable.authorId,
    }).from(opportunityApplicationsTable)
      .innerJoin(jobsTable, eq(jobsTable.id, opportunityApplicationsTable.jobId))
      .where(inArray(opportunityApplicationsTable.id, missingApplicationIds));
    for (const application of pairApplications) applicationById.set(application.id, application);
  }
  const memberRows = rooms.length
    ? await db.select().from(collaborationRoomMembersTable)
        .where(inArray(collaborationRoomMembersTable.roomId, rooms.map((room) => room.id)))
    : [];
  const membersByRoom = new Map<number, number[]>();
  for (const row of memberRows) {
    membersByRoom.set(row.roomId, [...(membersByRoom.get(row.roomId) ?? []), row.userId]);
  }
  const allMemberIds = [...new Set(rooms.flatMap((room) => {
    const request = room.requestId === null ? null : requestById.get(room.requestId);
    const application = room.opportunityApplicationId === null ? null : applicationById.get(room.opportunityApplicationId);
    return [
      ...(request ? [request.senderId, request.receiverId] : []),
      ...(application ? [application.authorId, application.applicantId] : []),
      ...(membersByRoom.get(room.id) ?? []),
    ];
  }))];
  const memberUsers = await roomMembersWithUsers(allMemberIds, userId);
  const memberUserById = new Map(memberUsers.map((u) => [u.id, u]));
  return rooms.map(room => {
    const request = room.requestId === null ? null : requestById.get(room.requestId) ?? null;
    const opportunity = room.opportunityApplicationId === null ? null : applicationById.get(room.opportunityApplicationId) ?? null;
    const ids = [...new Set([
      ...(request ? [request.senderId, request.receiverId] : []),
      ...(opportunity ? [opportunity.authorId, opportunity.applicantId] : []),
      ...(membersByRoom.get(room.id) ?? []),
    ])];
    // The pair's request/opportunity objects (which carry their private
    // messages) only ship to the pair themselves; explicit members get
    // member names, not the underlying conversation.
    const viewerIsPair = (request !== null && (request.senderId === userId || request.receiverId === userId))
      || (opportunity !== null && (opportunity.authorId === userId || opportunity.applicantId === userId));
    return {
      ...room,
      request: viewerIsPair ? request : null,
      opportunity: viewerIsPair ? opportunity : null,
      members: ids.map((id) => memberUserById.get(id)).filter(Boolean),
    };
  });
}

export async function createRoom(userId: number, input: { requestId: number; title: string; brief?: string; splitSuggestion?: Record<string, number> }) {
  const [request] = await db.select().from(collaborationRequestsTable).where(and(eq(collaborationRequestsTable.id, input.requestId), eq(collaborationRequestsTable.status, "accepted")));
  if (!request) return { kind: "missing" as const };
  if (!canAccessRoom(request, userId)) return { kind: "forbidden" as const };

  const [existing] = await db.select().from(collaborationRoomsTable).where(eq(collaborationRoomsTable.requestId, input.requestId));
  if (existing) return { kind: "exists" as const, room: existing };

  await db.insert(collaborationRoomsTable).values({
    requestId: input.requestId,
    createdById: userId,
    title: input.title,
    brief: input.brief ?? "",
    splitSuggestion: input.splitSuggestion ?? {},
  }).onConflictDoNothing({ target: collaborationRoomsTable.requestId });
  const [room] = await db.select().from(collaborationRoomsTable).where(eq(collaborationRoomsTable.requestId, input.requestId));
  return room ? { kind: existing ? "exists" as const : "created" as const, room } : { kind: "missing" as const };
}

export async function updateRoom(userId: number, roomId: number, input: { title?: string; brief?: string; splitSuggestion?: Record<string, number>; status?: "active" | "completed" | "cancelled" }) {
  const [room] = await db.select().from(collaborationRoomsTable).where(eq(collaborationRoomsTable.id, roomId));
  if (!room) return { kind: "missing" as const };
  // Closed rooms are read-only; completing/closing an active room is the
  // only status change, and a completed room cannot be reopened silently.
  if (room.status !== "active" && (input.title !== undefined || input.brief !== undefined || input.splitSuggestion !== undefined)) {
    return { kind: "conflict" as const };
  }
  if (input.status && room.status !== "active") return { kind: "conflict" as const };
  let otherUserId: number | null = null;
  if (room.requestId !== null) {
    const [request] = await db.select().from(collaborationRequestsTable)
      .where(and(eq(collaborationRequestsTable.id, room.requestId), eq(collaborationRequestsTable.status, "accepted")));
    if (!request) return { kind: "missing" as const };
    if (!canAccessRoom(request, userId)) {
      // Explicit members (0082) may edit, but only the pair can close.
      const access = await resolveRoomAccess(userId, roomId);
      if (access.kind !== "ok") return { kind: "forbidden" as const };
      if (input.status) return { kind: "forbidden" as const };
    }
    otherUserId = request.senderId === userId ? request.receiverId : request.senderId;
  } else if (room.opportunityApplicationId !== null) {
    const [application] = await db.select({
      applicantId: opportunityApplicationsTable.applicantId,
      status: opportunityApplicationsTable.status,
      authorId: jobsTable.authorId,
    }).from(opportunityApplicationsTable)
      .innerJoin(jobsTable, eq(jobsTable.id, opportunityApplicationsTable.jobId))
      .where(and(
        eq(opportunityApplicationsTable.id, room.opportunityApplicationId),
        inArray(opportunityApplicationsTable.status, ["accepted", "completed"]),
      ));
    if (!application) return { kind: "missing" as const };
    otherUserId = application.authorId === userId ? application.applicantId : application.authorId;
    if (!canAccessOpportunityWorkspace(application.status, application.authorId === userId, application.applicantId === userId)) {
      const access = await resolveRoomAccess(userId, roomId);
      if (access.kind !== "ok" || input.status) {
        return application.applicantId === userId || application.authorId === userId
          ? { kind: "missing" as const }
          : { kind: "forbidden" as const };
      }
    }
  } else {
    return { kind: "missing" as const };
  }

  const [updated] = await db.update(collaborationRoomsTable).set({ ...input, updatedAt: new Date() }).where(eq(collaborationRoomsTable.id, roomId)).returning();
  // Notify the whole room (pair + explicit members), not just the pair,
  // and land them on the Rooms tab where the room actually lives.
  const access = await resolveRoomAccess(userId, roomId).catch(() => null);
  const memberIds = access && access.memberIds.length
    ? access.memberIds
    : (otherUserId ? [otherUserId] : []);
  await notifyRoomMembers(
    memberIds, userId, room,
    input.status === "completed"
      ? `marked the room "${room.title}" complete`
      : input.status === "cancelled"
        ? `closed the room "${room.title}"`
        : `updated the room "${room.title}"`,
    `room_update:${roomId}`,
    15 * 60_000,
  ).catch(() => {});
  return { kind: "updated" as const, room: updated };
}

/** Single room read with the same access rules as list/update. */
export async function getRoom(userId: number, roomId: number) {
  const result = await getRoomForPair(userId, roomId);
  const access = await resolveRoomAccess(userId, roomId);
  if (result.kind === "ok") {
    return { kind: "ok" as const, room: { ...result.room, members: await roomMembersWithUsers(access.memberIds, userId) } };
  }
  if (access.kind === "ok" && access.room) {
    return {
      kind: "ok" as const,
      room: {
        ...access.room, request: null, otherUser: null, opportunity: null,
        members: await roomMembersWithUsers(access.memberIds, userId),
      },
    };
  }
  return result;
}

async function getRoomForPair(userId: number, roomId: number) {
  const [room] = await db.select().from(collaborationRoomsTable).where(eq(collaborationRoomsTable.id, roomId));
  if (!room) return { kind: "missing" as const };
  if (room.requestId !== null) {
    const [request] = await db.select().from(collaborationRequestsTable)
      .where(and(eq(collaborationRequestsTable.id, room.requestId), eq(collaborationRequestsTable.status, "accepted")));
    if (!request) return { kind: "missing" as const };
    if (!canAccessRoom(request, userId)) return { kind: "forbidden" as const };
    const otherId = request.senderId === userId ? request.receiverId : request.senderId;
    const [other] = await getUsersWithCounts([otherId], userId);
    return { kind: "ok" as const, room: { ...room, request, otherUser: other ?? null, opportunity: null } };
  }
  if (room.opportunityApplicationId !== null) {
    const [application] = await db.select({
      id: opportunityApplicationsTable.id,
      jobId: opportunityApplicationsTable.jobId,
      applicantId: opportunityApplicationsTable.applicantId,
      status: opportunityApplicationsTable.status,
      title: jobsTable.title,
      authorId: jobsTable.authorId,
    }).from(opportunityApplicationsTable)
      .innerJoin(jobsTable, eq(jobsTable.id, opportunityApplicationsTable.jobId))
      .where(and(
        eq(opportunityApplicationsTable.id, room.opportunityApplicationId),
        inArray(opportunityApplicationsTable.status, ["accepted", "completed"]),
      ));
    if (!application) return { kind: "missing" as const };
    if (!canAccessOpportunityWorkspace(application.status, application.authorId === userId, application.applicantId === userId)) {
      return application.applicantId === userId || application.authorId === userId
        ? { kind: "missing" as const }
        : { kind: "forbidden" as const };
    }
    const otherId = application.authorId === userId ? application.applicantId : application.authorId;
    const [other] = await getUsersWithCounts([otherId], userId);
    return { kind: "ok" as const, room: { ...room, request: null, otherUser: other ?? null, opportunity: application } };
  }
  return { kind: "missing" as const };
}

/**
 * Invite a user to apply to your job/opportunity. Author-only, job must
 * be live, target must be a live unblocked user who has not already
 * applied. Notification dedupes per job+target for 7 days.
 */
export async function inviteToJob(
  authorId: number,
  input: { jobId: number; userId?: number; username?: string; message?: string },
) {
  const [job] = await db.select({
    id: jobsTable.id, title: jobsTable.title, authorId: jobsTable.authorId,
    isActive: jobsTable.isActive, isApproved: jobsTable.isApproved, moderationStatus: jobsTable.moderationStatus,
  }).from(jobsTable).where(eq(jobsTable.id, input.jobId));
  if (!job) return { kind: "job_missing" as const };
  if (job.authorId !== authorId) return { kind: "forbidden" as const };
  if (!job.isActive || !job.isApproved || job.moderationStatus !== "published") {
    return { kind: "job_unavailable" as const };
  }
  const [target] = input.userId
    ? await db.select({ id: usersTable.id, username: usersTable.username, displayName: usersTable.displayName, isDeleted: usersTable.isDeleted, isBanned: usersTable.isBanned, isAi: usersTable.isAi })
        .from(usersTable).where(eq(usersTable.id, input.userId))
    : await db.select({ id: usersTable.id, username: usersTable.username, displayName: usersTable.displayName, isDeleted: usersTable.isDeleted, isBanned: usersTable.isBanned, isAi: usersTable.isAi })
        .from(usersTable).where(eq(usersTable.username, (input.username ?? "").trim().replace(/^@/, "")));
  if (!target || target.isDeleted || target.isBanned) return { kind: "user_missing" as const };
  if (target.id === authorId) return { kind: "self" as const };
  if (await isBlockedBetween(authorId, target.id)) return { kind: "forbidden" as const };
  const [existingApplication] = await db.select({ id: opportunityApplicationsTable.id, status: opportunityApplicationsTable.status })
    .from(opportunityApplicationsTable)
    .where(and(eq(opportunityApplicationsTable.jobId, job.id), eq(opportunityApplicationsTable.applicantId, target.id)));
  if (existingApplication) return { kind: "already_applied" as const, status: existingApplication.status };

  const { notify } = await import("../notifications/notification.service");
  const note = input.message?.trim().slice(0, 500);
  await notify({
    userId: target.id,
    actorId: authorId,
    type: "workspace_update",
    title: "Invited to apply",
    message: `invited you to apply to "${job.title}"${note ? `: ${note}` : ""}`,
    url: `/workspace?tab=opportunities&job=${job.id}`,
    digestGroup: `job_invite:${job.id}:${target.id}`,
    dedupeWindowMs: 7 * 24 * 60 * 60_000,
  });
  return {
    kind: "invited" as const,
    job: { id: job.id, title: job.title },
    invitedUser: { id: target.id, username: target.username, displayName: target.displayName, isAi: target.isAi === true },
  };
}

/* ── Room activity: extra members, messages, tasks (0082) ─────────────────
 * Access = the original pair (existing rules above) OR an explicit
 * member row added by a participant. Closed rooms are read-only. */


type RoomRow = typeof collaborationRoomsTable.$inferSelect;

async function roomPair(room: RoomRow): Promise<{ pairIds: number[] | null; pairAccessible: boolean }> {
  if (room.requestId !== null) {
    const [request] = await db.select().from(collaborationRequestsTable)
      .where(eq(collaborationRequestsTable.id, room.requestId));
    if (!request) return { pairIds: null, pairAccessible: false };
    return {
      pairIds: [request.senderId, request.receiverId],
      pairAccessible: request.status === "accepted",
    };
  }
  if (room.opportunityApplicationId !== null) {
    const [application] = await db.select({
      applicantId: opportunityApplicationsTable.applicantId,
      status: opportunityApplicationsTable.status,
      authorId: jobsTable.authorId,
    }).from(opportunityApplicationsTable)
      .innerJoin(jobsTable, eq(jobsTable.id, opportunityApplicationsTable.jobId))
      .where(eq(opportunityApplicationsTable.id, room.opportunityApplicationId));
    if (!application) return { pairIds: null, pairAccessible: false };
    return {
      pairIds: [application.authorId, application.applicantId],
      pairAccessible: canAccessOpportunityWorkspace(application.status, true, false),
    };
  }
  return { pairIds: null, pairAccessible: false };
}

export async function resolveRoomAccess(userId: number, roomId: number) {
  const [room] = await db.select().from(collaborationRoomsTable)
    .where(eq(collaborationRoomsTable.id, roomId));
  if (!room) return { kind: "missing" as const, room: null, memberIds: [] as number[] };
  const [{ pairIds, pairAccessible }, explicit] = await Promise.all([
    roomPair(room),
    db.select({ userId: collaborationRoomMembersTable.userId })
      .from(collaborationRoomMembersTable)
      .where(eq(collaborationRoomMembersTable.roomId, roomId)),
  ]);
  const explicitMemberIds = explicit.map((row) => row.userId);
  const decision = decideRoomAccess({ userId, pairIds, pairAccessible, explicitMemberIds });
  const memberIds = [...new Set([...(pairIds ?? []), ...explicitMemberIds])];
  if (decision !== "ok") return { kind: decision, room, memberIds };
  return { kind: "ok" as const, room, memberIds, pairIds, explicitMemberIds };
}

async function roomMembersWithUsers(memberIds: number[], viewerId: number) {
  if (!memberIds.length) return [];
  const users = await getUsersWithCounts(memberIds, viewerId);
  const byId = new Map(users.map((u: any) => [u.id, u]));
  return memberIds
    .map((id) => byId.get(id))
    .filter(Boolean)
    .map((u: any) => ({
      id: u.id, userId: u.id, username: u.username, displayName: u.displayName,
      avatarUrl: u.avatarUrl ?? null, isAi: u.isAi === true,
    }));
}

async function notifyRoomMembers(
  memberIds: number[],
  actorId: number,
  room: RoomRow,
  message: string,
  digestGroup: string,
  dedupeWindowMs: number,
) {
  const recipients = roomNotificationRecipients(memberIds, actorId);
  if (!recipients.length) return;
  const { notify } = await import("../notifications/notification.service");
  await Promise.all(recipients.map((userId) => notify({
    userId,
    actorId,
    type: "workspace_update",
    title: "Workspace update",
    message,
    url: "/workspace?tab=rooms",
    digestGroup,
    dedupeWindowMs,
  }).catch(() => undefined)));
}

export async function getRoomMembers(userId: number, roomId: number) {
  const access = await resolveRoomAccess(userId, roomId);
  if (access.kind !== "ok") return access;
  return { kind: "ok" as const, members: await roomMembersWithUsers(access.memberIds, userId) };
}

export async function addRoomMember(userId: number, roomId: number, username: string) {
  const access = await resolveRoomAccess(userId, roomId);
  if (access.kind !== "ok" || !access.room) return access;
  if (access.room.status !== "active") return { kind: "conflict" as const };
  const [target] = await db.select({
    id: usersTable.id, username: usersTable.username, displayName: usersTable.displayName,
    avatarUrl: usersTable.avatarUrl, isAi: usersTable.isAi,
    isDeleted: usersTable.isDeleted, isBanned: usersTable.isBanned,
  }).from(usersTable).where(eq(usersTable.username, username.trim().replace(/^@/, "")));
  if (!target || target.isDeleted || target.isBanned) return { kind: "user_missing" as const };
  if (access.memberIds.includes(target.id)) {
    return { kind: "exists" as const, member: { ...target, userId: target.id, isAi: target.isAi === true } };
  }
  if (access.memberIds.length >= ROOM_MEMBER_CAP) return { kind: "full" as const };
  // A block with ANY current member bars entry: adding must never put
  // two people who blocked each other into the same room.
  for (const memberId of access.memberIds) {
    if (await isBlockedBetween(memberId, target.id)) return { kind: "blocked" as const };
  }
  await db.insert(collaborationRoomMembersTable)
    .values({ roomId, userId: target.id, addedById: userId })
    .onConflictDoNothing({
      target: [collaborationRoomMembersTable.roomId, collaborationRoomMembersTable.userId],
    });
  const { notify } = await import("../notifications/notification.service");
  await notify({
    userId: target.id,
    actorId: userId,
    type: "workspace_update",
    title: "Added to a workspace room",
    message: `added you to the room "${access.room.title}"`,
    url: "/workspace?tab=rooms",
    digestGroup: `room_member:${roomId}:${target.id}`,
    dedupeWindowMs: 0,
  }).catch(() => undefined);
  return {
    kind: "added" as const,
    member: { ...target, userId: target.id, isAi: target.isAi === true },
    members: await roomMembersWithUsers([...access.memberIds, target.id], userId),
  };
}

export async function listRoomMessages(
  userId: number,
  roomId: number,
  opts: { before?: unknown; limit?: unknown } = {},
) {
  const access = await resolveRoomAccess(userId, roomId);
  if (access.kind !== "ok") return access;
  const limit = clampRoomMessageLimit(opts.limit);
  const before = Number(opts.before);
  const rows = await db.select().from(collaborationRoomMessagesTable)
    .where(and(
      eq(collaborationRoomMessagesTable.roomId, roomId),
      ...(Number.isInteger(before) && before > 0 ? [lt(collaborationRoomMessagesTable.id, before)] : []),
    ))
    .orderBy(desc(collaborationRoomMessagesTable.id))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const page = (hasMore ? rows.slice(0, limit) : rows).reverse();
  const authors = await roomMembersWithUsers([...new Set(page.map((m) => m.authorId))], userId);
  const byId = new Map(authors.map((a) => [a.id, a]));
  return {
    kind: "ok" as const,
    messages: page.map((m) => ({ ...m, author: byId.get(m.authorId) ?? null })),
    hasMore,
    nextCursor: hasMore && page.length ? page[0].id : null,
  };
}

export async function postRoomMessage(userId: number, roomId: number, content: unknown) {
  const validated = validateRoomMessage(content);
  if (!validated.ok) return { kind: "invalid" as const, error: validated.error };
  const access = await resolveRoomAccess(userId, roomId);
  if (access.kind !== "ok" || !access.room) return access;
  if (access.room.status !== "active") return { kind: "conflict" as const };
  const [message] = await db.insert(collaborationRoomMessagesTable)
    .values({ roomId, authorId: userId, content: validated.content })
    .returning();
  await db.update(collaborationRoomsTable).set({ updatedAt: new Date() })
    .where(eq(collaborationRoomsTable.id, roomId));
  const [author] = await roomMembersWithUsers([userId], userId);
  await notifyRoomMembers(
    access.memberIds, userId, access.room,
    `posted in the room "${access.room.title}"`,
    `room_message:${roomId}`,
    15 * 60_000,
  );
  return { kind: "created" as const, message: { ...message, author: author ?? null } };
}

function taskShape(task: typeof collaborationRoomTasksTable.$inferSelect, assignee: unknown = null) {
  return { ...task, done: task.status === "done", assignee };
}

export async function listRoomTasks(userId: number, roomId: number) {
  const access = await resolveRoomAccess(userId, roomId);
  if (access.kind !== "ok") return access;
  const rows = await db.select().from(collaborationRoomTasksTable)
    .where(eq(collaborationRoomTasksTable.roomId, roomId))
    .orderBy(asc(collaborationRoomTasksTable.createdAt), asc(collaborationRoomTasksTable.id))
    .limit(ROOM_TASK_CAP);
  const assignees = await roomMembersWithUsers(
    [...new Set(rows.map((t) => t.assigneeId).filter((id): id is number => id !== null))],
    userId,
  );
  const byId = new Map(assignees.map((a) => [a.id, a]));
  return {
    kind: "ok" as const,
    tasks: rows.map((t) => taskShape(t, t.assigneeId ? byId.get(t.assigneeId) ?? null : null)),
  };
}

export async function createRoomTask(
  userId: number,
  roomId: number,
  input: { title?: unknown; assigneeId?: unknown },
) {
  const validated = validateRoomTaskTitle(input.title);
  if (!validated.ok) return { kind: "invalid" as const, error: validated.error };
  const access = await resolveRoomAccess(userId, roomId);
  if (access.kind !== "ok" || !access.room) return access;
  if (access.room.status !== "active") return { kind: "conflict" as const };
  const assigneeId = Number.isInteger(input.assigneeId) ? (input.assigneeId as number) : null;
  if (assigneeId !== null && !access.memberIds.includes(assigneeId)) {
    return { kind: "invalid" as const, error: "Assignee must be a room member" };
  }
  const [total] = await db.select({ value: count() }).from(collaborationRoomTasksTable)
    .where(eq(collaborationRoomTasksTable.roomId, roomId));
  if (Number(total?.value ?? 0) >= ROOM_TASK_CAP) return { kind: "full" as const };
  const [task] = await db.insert(collaborationRoomTasksTable)
    .values({ roomId, title: validated.title, createdById: userId, assigneeId })
    .returning();
  await notifyRoomMembers(
    access.memberIds, userId, access.room,
    `added a task in the room "${access.room.title}": ${validated.title}`,
    `room_task:${roomId}`,
    15 * 60_000,
  );
  const [assignee] = assigneeId ? await roomMembersWithUsers([assigneeId], userId) : [];
  return { kind: "created" as const, task: taskShape(task, assignee ?? null) };
}

export async function updateRoomTask(
  userId: number,
  roomId: number,
  taskId: number,
  input: { title?: unknown; status?: unknown; done?: unknown; assigneeId?: unknown },
) {
  const access = await resolveRoomAccess(userId, roomId);
  if (access.kind !== "ok" || !access.room) return access;
  if (access.room.status !== "active") return { kind: "conflict" as const };
  const updates: Partial<typeof collaborationRoomTasksTable.$inferInsert> = { updatedAt: new Date() };
  if (input.title !== undefined) {
    const validated = validateRoomTaskTitle(input.title);
    if (!validated.ok) return { kind: "invalid" as const, error: validated.error };
    updates.title = validated.title;
  }
  const status = resolveTaskStatus(input);
  if (input.status !== undefined || input.done !== undefined) {
    if (status === null) return { kind: "invalid" as const, error: "status must be open or done" };
    updates.status = status;
    updates.completedAt = status === "done" ? new Date() : null;
  }
  if (input.assigneeId !== undefined) {
    const assigneeId = input.assigneeId === null ? null : Number(input.assigneeId);
    if (assigneeId !== null && (!Number.isInteger(assigneeId) || !access.memberIds.includes(assigneeId))) {
      return { kind: "invalid" as const, error: "Assignee must be a room member" };
    }
    updates.assigneeId = assigneeId;
  }
  if (Object.keys(updates).length === 1) {
    return { kind: "invalid" as const, error: "No task updates provided" };
  }
  const [task] = await db.update(collaborationRoomTasksTable).set(updates)
    .where(and(
      eq(collaborationRoomTasksTable.id, taskId),
      eq(collaborationRoomTasksTable.roomId, roomId),
    ))
    .returning();
  if (!task) return { kind: "task_missing" as const };
  if (updates.status !== undefined) {
    await notifyRoomMembers(
      access.memberIds, userId, access.room,
      updates.status === "done"
        ? `completed a task in the room "${access.room.title}": ${task.title}`
        : `reopened a task in the room "${access.room.title}": ${task.title}`,
      `room_task_update:${roomId}`,
      15 * 60_000,
    );
  }
  const [assignee] = task.assigneeId ? await roomMembersWithUsers([task.assigneeId], userId) : [];
  return { kind: "updated" as const, task: taskShape(task, assignee ?? null) };
}
