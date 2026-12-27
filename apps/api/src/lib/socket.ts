import { Server as HttpServer } from "http";
import { Server as SocketServer } from "socket.io";
import { logger } from "./logger";
import { getSessionAuthVersion, getSessionUserId, isSessionActive, isTokenBlacklisted } from "./auth";
import { db } from "@workspace/db";
import { conversationsTable, conversationParticipantsTable, postsTable, supportTicketsTable, usersTable, groupMembersTable } from "@workspace/db/schema";
import { and, eq } from "drizzle-orm";
import { isAllowedOrigin } from "./corsOrigins";
import { getAccountBanStatus } from "./accountRestriction";
import { accessiblePostCondition } from "../features/posts/postVisibility";
import {
  FixedWindowRateLimiter,
  JOIN_LIMIT,
  MESSAGE_SEND_LIMIT,
  TYPING_LIMIT,
  validateMessageContent,
} from "../features/messaging/messaging.logic";

// Socket events share the HTTP spam ceilings: message:send previously
// bypassed the 20/min HTTP limit entirely.
const sendLimiter = new FixedWindowRateLimiter(MESSAGE_SEND_LIMIT.max, MESSAGE_SEND_LIMIT.windowMs);
const typingLimiter = new FixedWindowRateLimiter(TYPING_LIMIT.max, TYPING_LIMIT.windowMs);
const joinLimiter = new FixedWindowRateLimiter(JOIN_LIMIT.max, JOIN_LIMIT.windowMs);

let io: SocketServer | null = null;

async function canUseConversation(conversationId: number, userId: number): Promise<boolean> {
  const [participant] = await db
    .select({ id: conversationParticipantsTable.id })
    .from(conversationParticipantsTable)
    .where(and(eq(conversationParticipantsTable.conversationId, conversationId), eq(conversationParticipantsTable.userId, userId)))
    .limit(1);
  if (!participant) return false;
  const [conversation] = await db.select({ requestStatus: conversationsTable.requestStatus, isGroup: conversationsTable.isGroup })
    .from(conversationsTable).where(eq(conversationsTable.id, conversationId)).limit(1);
  if (conversation?.requestStatus !== "accepted") return false;
  if (conversation.isGroup) return true;
  const participants = await db.select({ userId: conversationParticipantsTable.userId })
    .from(conversationParticipantsTable)
    .where(eq(conversationParticipantsTable.conversationId, conversationId));
  const { isBlockedBetween } = await import("../features/safety/blocks.service");
  for (const participant of participants.filter((entry) => entry.userId !== userId)) {
    if (await isBlockedBetween(userId, participant.userId)) return false;
  }
  return true;
}

async function canJoinSupportTicket(ticketId: number, userId: number): Promise<boolean> {
  const [ticket] = await db
    .select({ ownerId: supportTicketsTable.userId })
    .from(supportTicketsTable)
    .where(eq(supportTicketsTable.id, ticketId))
    .limit(1);
  if (ticket?.ownerId === userId) return true;
  const [user] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  return user?.role === "admin" || user?.role === "super_admin";
}

async function canJoinPost(postId: number, userId: number): Promise<boolean> {
  const [post] = await db
    .select({ id: postsTable.id })
    .from(postsTable)
    .where(and(eq(postsTable.id, postId), accessiblePostCondition(userId)))
    .limit(1);
  return Boolean(post);
}

async function publishGroupPresence(groupId: number): Promise<void> {
  if (!io) return;
  const room = `group:${groupId}`;
  const sockets = await io.in(room).fetchSockets();
  const onlineCount = new Set(sockets.map((socket) => socket.data.userId).filter(Number.isInteger)).size;
  io.to(room).emit("group:presence", { groupId, onlineCount });
}

export function setupSocket(httpServer: HttpServer): SocketServer {
  const appUrl = process.env.APP_URL ?? "";
  
  void appUrl;
  io = new SocketServer(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (isAllowedOrigin(origin)) callback(null, true);
        else callback(new Error("Not allowed by CORS"));
      },
      credentials: true,
      methods: ["GET", "POST"],
    },
    path: "/api/socket.io",
  });

  io.use(async (socket, next) => {
    const authToken = socket.handshake.auth?.token;
    const header = socket.handshake.headers.authorization;
    const token = typeof authToken === "string"
      ? authToken
      : header?.startsWith("Bearer ")
        ? header.slice(7)
        : null;
    const userId = token ? getSessionUserId(token) : null;
    if (!userId || (await isTokenBlacklisted(token!)) || !(await isSessionActive(token!, userId))) {
      next(new Error("Unauthorized"));
      return;
    }
    const [user] = await db.select({
      authVersion: usersTable.authVersion,
      isDeleted: usersTable.isDeleted,
      isBanned: usersTable.isBanned,
      bannedUntil: usersTable.bannedUntil,
    }).from(usersTable).where(eq(usersTable.id, userId));
    const banStatus = user ? getAccountBanStatus(user.isBanned, user.bannedUntil) : null;
    if (!user || user.isDeleted || getSessionAuthVersion(token!) !== user.authVersion
      || banStatus?.kind === "temporary" || banStatus?.kind === "permanent") {
      next(new Error("Unauthorized"));
      return;
    }
    socket.data.userId = userId;
    socket.data.authToken = token;
    next();
  });

  io.on("connection", (socket) => {
    socket.data.groupIds = [] as number[];
    // Join the user's personal room immediately on (re)connect. Relying on
    // the client to emit join:user after connecting meant every automatic
    // reconnect silently dropped realtime notifications until page reload.
    socket.join(`user:${socket.data.userId}`);
    logger.info({ socketId: socket.id }, "Client connected");

    socket.use(async (_event, next) => {
      const token = socket.data.authToken as string;
      const userId = getSessionUserId(token);
      try {
        if (!userId || await isTokenBlacklisted(token) || !(await isSessionActive(token, userId))) throw new Error("Unauthorized");
        const [user] = await db.select({
          authVersion: usersTable.authVersion,
          isDeleted: usersTable.isDeleted,
          isBanned: usersTable.isBanned,
          bannedUntil: usersTable.bannedUntil,
        }).from(usersTable).where(eq(usersTable.id, userId));
        const banStatus = user ? getAccountBanStatus(user.isBanned, user.bannedUntil) : null;
        if (!user || user.isDeleted || getSessionAuthVersion(token) !== user.authVersion
          || banStatus?.kind === "temporary" || banStatus?.kind === "permanent") {
          throw new Error("Unauthorized");
        }
        next();
      } catch {
        socket.disconnect(true);
        next(new Error("Unauthorized"));
      }
    });

    socket.on("join:user", (userId: number) => {
      if (userId !== socket.data.userId) return;
      socket.join(`user:${userId}`);
      logger.info({ socketId: socket.id, userId }, "User joined their room");
    });

    socket.on("join:conversation", async (conversationId: number) => {
      if (!joinLimiter.tryConsume(`user:${socket.data.userId}`)) return;
      if (!Number.isInteger(conversationId) || conversationId <= 0) return;
      if (!(await canUseConversation(conversationId, socket.data.userId))) return;
      socket.join(`conversation:${conversationId}`);
    });

    socket.on("leave:conversation", (conversationId: number) => {
      if (!Number.isInteger(conversationId) || conversationId <= 0) return;
      socket.leave(`conversation:${conversationId}`);
    });

    socket.on("join:group", async (groupId: number) => {
      if (!Number.isInteger(groupId) || groupId <= 0) return;
      const [membership] = await db.select({ status: groupMembersTable.status })
        .from(groupMembersTable)
        .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, socket.data.userId)));
      if (!membership || !["active", "muted"].includes(membership.status)) return;
      const room = `group:${groupId}`;
      socket.join(room);
      const groupIds = socket.data.groupIds as number[];
      if (!groupIds.includes(groupId)) groupIds.push(groupId);
      await publishGroupPresence(groupId);
    });

    socket.on("leave:group", async (groupId: number) => {
      if (!Number.isInteger(groupId) || groupId <= 0) return;
      socket.leave(`group:${groupId}`);
      socket.data.groupIds = (socket.data.groupIds as number[]).filter((joinedGroupId) => joinedGroupId !== groupId);
      await publishGroupPresence(groupId);
    });

    socket.on("message:send", async (
      data: { conversationId: number; content: string; clientMessageId?: string },
      ack?: (result: { ok: boolean; message?: unknown; error?: string }) => void,
    ) => {
      const reply = typeof ack === "function" ? ack : () => {};
      if (!Number.isInteger(data?.conversationId) || data.conversationId <= 0
        || !validateMessageContent(data?.content).ok) {
        reply({ ok: false, error: "Invalid message" });
        return;
      }
      if (!sendLimiter.tryConsume(`user:${socket.data.userId}`)) {
        reply({ ok: false, error: "You are sending messages too quickly. Please wait a moment." });
        socket.emit("message:error", { conversationId: data.conversationId, error: "rate_limited" });
        return;
      }
      try {
        const { sendMessage } = await import("../features/messaging/messaging.service");
        const message = await sendMessage(socket.data.userId, {
          conversationId: data.conversationId,
          content: data.content,
          clientMessageId: typeof data.clientMessageId === "string" ? data.clientMessageId : undefined,
        });
        reply({ ok: true, message });
      } catch (error) {
        logger.warn({ err: error, userId: socket.data.userId, conversationId: data.conversationId }, "Socket message rejected");
        const code = error instanceof Error ? error.message : "send_failed";
        reply({ ok: false, error: code });
        socket.emit("message:error", { conversationId: data.conversationId, error: code });
      }
    });

    socket.on("typing:start", async (data: { conversationId: number; userId: number }) => {
      if (!typingLimiter.tryConsume(`user:${socket.data.userId}`)) return;
      if (!Number.isInteger(data?.conversationId) || !(await canUseConversation(data.conversationId, socket.data.userId))) return;
      socket.to(`conversation:${data.conversationId}`).emit("typing:start", { conversationId: data.conversationId, userId: socket.data.userId });
    });

    socket.on("typing:stop", async (data: { conversationId: number; userId: number }) => {
      if (!typingLimiter.tryConsume(`user:${socket.data.userId}`)) return;
      if (!Number.isInteger(data?.conversationId) || !(await canUseConversation(data.conversationId, socket.data.userId))) return;
      socket.to(`conversation:${data.conversationId}`).emit("typing:stop", { conversationId: data.conversationId, userId: socket.data.userId });
    });

    socket.on("join:support", async (ticketId: number) => {
      if (!Number.isInteger(ticketId) || !(await canJoinSupportTicket(ticketId, socket.data.userId))) return;
      socket.join(`support:${ticketId}`);
    });

    socket.on("join:post", async (postId: number) => {
      if (!Number.isInteger(postId) || !(await canJoinPost(postId, socket.data.userId))) return;
      socket.join(`post:${postId}`);
      // Count simultaneous readers in this post room
      try {
        const room = io?.sockets.adapter.rooms.get(`post:${postId}`);
        const liveCount = room ? room.size : 0;
        io?.to(`post:${postId}`).emit("view_update", { postId, liveCount });

        if (liveCount >= 3) {
          const { getRedis } = await import("./redis");
          const redis = getRedis();
          const notifKey = `live-notif:${postId}`;
          const alreadySent = redis ? await redis.get(notifKey) : null;
          if (!alreadySent) {
            const { db } = await import("@workspace/db");
            const { postsTable } = await import("@workspace/db/schema");
            const { eq } = await import("drizzle-orm");
            const [post] = await db
              .select({ authorId: postsTable.authorId, title: postsTable.title })
              .from(postsTable)
              .where(eq(postsTable.id, postId));
            if (post?.authorId) {
              const { notify } = await import("../features/notifications/notification.service");
              await notify({
                userId: post.authorId,
                type: "system",
                title: `🔥 ${liveCount} people reading your post right now`,
                message: `"${(post.title ?? "Your post").slice(0, 50)}" has ${liveCount} simultaneous readers.`,
                url: `/post/${postId}`,
                postId,
              });
              if (redis) await redis.set(notifKey, "1", { ex: 3600 });
            }
          }
        }
      } catch (error) {
        logger.warn({ error, postId }, "Failed to update live view count");
      }
    });

    socket.on("disconnect", () => {
      const groupIds = socket.data.groupIds as number[];
      for (const groupId of groupIds) void publishGroupPresence(groupId);
    });

    socket.on("leave:post", (postId: number) => {
      socket.leave(`post:${postId}`);
    });

    socket.on("join:admin", () => {
      void db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, socket.data.userId)).limit(1)
        .then(([user]) => {
          if (user?.role === "admin" || user?.role === "super_admin") socket.join("admin:monitoring");
        })
        .catch((error) => logger.warn({ error, userId: socket.data.userId }, "Failed to authorize admin socket room"));
    });
    socket.on("leave:admin", () => {
      socket.leave("admin:monitoring");
    });

    socket.on("disconnect", () => {
      logger.info({ socketId: socket.id }, "Client disconnected");
    });
  });

  return io;
}

/** Remove a user's sockets from a conversation room (e.g. after a block). */
export function evictUserFromConversation(userId: number, conversationId: number): void {
  for (const socket of io?.sockets.sockets.values() ?? []) {
    if (socket.data.userId === userId) socket.leave(`conversation:${conversationId}`);
  }
}

export function disconnectUserSockets(userId: number): void {
  for (const socket of io?.sockets.sockets.values() ?? []) {
    if (socket.data.userId === userId) socket.disconnect(true);
  }
}

export function emitToUser(userId: number, event: string, data: any) {
  io?.to(`user:${userId}`).emit(event, data);
}

export function emitToConversation(conversationId: number, event: string, data: any) {
  io?.to(`conversation:${conversationId}`).emit(event, data);
}

export function emitToSupportTicket(ticketId: number, event: string, data: any) {
  io?.to(`support:${ticketId}`).emit(event, data);
}

export function emitToPost(postId: number, event: string, data: unknown): void {
  io?.to(`post:${postId}`).emit(event, data);
}

export function emitToAdmins(event: string, data: unknown): void {
  io?.to("admin:monitoring").emit(event, data);
}

export function getIO(): SocketServer | null {
  return io;
}
