import { Router } from "express";
import { appUrl as getAppUrl } from "../../lib/appUrl";
import { z } from "zod";
import { db } from "@workspace/db";
import { adminLogsTable, chainsTable, commentsTable, conversationParticipantsTable, groupsTable, jobsTable, libraryEntriesTable, messagesTable, portfolioItemsTable, postsTable, reportsTable, safetyPreferencesTable, seriesTable, serviceListingsTable, supportMessagesTable, supportTicketsTable, uploadedFilesTable, usersTable } from "@workspace/db/schema";
import { and, asc, count, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { requireAuth, requirePermission } from "../../middleware/admin";
import { preventSpam } from "../../middleware/abuseProtection";
import { validateBody, validateParams } from "../../middleware/validate";
import { emitToSupportTicket, emitToUser } from "../../lib/socket";
import { logger } from "../../lib/logger";
import { notify } from "../notifications/notification.service";
import { sendEmail } from "../email/email.service";
import { assertOwnedMediaUrls } from "../uploads/upload.ownership";
import { escapeHtmlAttr, escapeHtmlText } from "../../lib/htmlEscape";
import { canOwnerTransitionStatus, canTransitionStatus, isPublicIntakeMessage, parsePublicIntakeEmail, statusAfterOwnerReply, ticketAging } from "./support.logic";
import { mergeSafetyPreferences, validateReportTarget } from "../messaging/messaging.logic";

export const supportRouter = Router();
supportRouter.use(requireAuth);

const SUPPORT_STAFF_ROLES = new Set(["moderator", "admin", "super_admin"]);

function getSupportSenderLabel(
  message: { userId: number; message: string },
  ticket: { userId: number },
  sender: { role: string; displayName: string | null; username: string },
) {
  const publicIntake = ticket.userId === message.userId
    && SUPPORT_STAFF_ROLES.has(sender.role)
    && /^(Name:|APPEAL\b|DMCA TAKEDOWN\b)/i.test(message.message);
  if (publicIntake) {
    const name = message.message.match(/^Name:\s*(.+)$/im)?.[1]?.trim();
    return name ? `${name} (Customer)` : "Customer";
  }
  if (SUPPORT_STAFF_ROLES.has(sender.role)) return "QuillHive Support";
  return sender.displayName || sender.username || `User #${message.userId}`;
}

async function getTicketMessages(ticket: { id: number; userId: number }) {
  const rows = await db.select({
    message: supportMessagesTable,
    senderRole: usersTable.role,
    senderDisplayName: usersTable.displayName,
    senderUsername: usersTable.username,
  })
    .from(supportMessagesTable)
    .innerJoin(usersTable, eq(usersTable.id, supportMessagesTable.userId))
    .where(eq(supportMessagesTable.ticketId, ticket.id))
    .orderBy(supportMessagesTable.createdAt);
  return rows.map(({ message, senderRole, senderDisplayName, senderUsername }) => ({
    ...message,
    senderLabel: getSupportSenderLabel(message, ticket, {
      role: senderRole,
      displayName: senderDisplayName,
      username: senderUsername,
    }),
  }));
}

/**
 * A support attachment must be the attacher's own upload AND in the private
 * "support" category: a general/post upload is publicly readable by id, so
 * attaching one would silently publish a private support file.
 */
async function assertSupportAttachment(userId: number, fileId: number) {
  const ownership = await assertOwnedMediaUrls(userId, [`/api/file/${fileId}`]);
  if (!ownership.ok) return ownership;
  const [file] = await db.select({ category: uploadedFilesTable.category })
    .from(uploadedFilesTable).where(eq(uploadedFilesTable.id, fileId)).limit(1);
  if (!file || file.category !== "support") {
    return { ok: false as const, status: 400, error: "Support attachments must be uploaded as private support files." };
  }
  return { ok: true as const };
}

supportRouter.get("/tickets", async (req: any, res) => {
  const tickets = await db
    .select()
    .from(supportTicketsTable)
    .where(eq(supportTicketsTable.userId, req.currentUser.id))
    .orderBy(desc(supportTicketsTable.updatedAt));
  return res.json({ tickets });
});

supportRouter.get("/admin/tickets", requirePermission("manage_support"), async (req: any, res) => {
  const rawLimit = Number(req.query.limit);
  const rawOffset = Number(req.query.offset);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(200, rawLimit) : 100;
  const offset = Number.isInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0;
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  if (status && !["open", "pending", "resolved", "closed"].includes(status)) {
    return res.status(400).json({ error: "Invalid status" });
  }
  const assigned = typeof req.query.assigned === "string" ? req.query.assigned : undefined;
  if (assigned && !["me", "unassigned"].includes(assigned)) {
    return res.status(400).json({ error: "Invalid assigned filter" });
  }
  const conditions = [
    status ? eq(supportTicketsTable.status, status) : undefined,
    assigned === "me" ? eq(supportTicketsTable.assignedTo, req.currentUser.id) : undefined,
    assigned === "unassigned" ? isNull(supportTicketsTable.assignedTo) : undefined,
  ].filter(Boolean);
  const tickets = await db
    .select({
      id: supportTicketsTable.id,
      userId: supportTicketsTable.userId,
      subject: supportTicketsTable.subject,
      category: supportTicketsTable.category,
      severity: supportTicketsTable.severity,
      status: supportTicketsTable.status,
      assignedTo: supportTicketsTable.assignedTo,
      assignedAt: supportTicketsTable.assignedAt,
      createdAt: supportTicketsTable.createdAt,
      updatedAt: supportTicketsTable.updatedAt,
      username: usersTable.username,
      displayName: usersTable.displayName,
      email: usersTable.email,
    })
    .from(supportTicketsTable)
    .leftJoin(usersTable, eq(usersTable.id, supportTicketsTable.userId))
    .where(conditions.length ? and(...conditions) : undefined)
    // Queue order: active tickets first, most severe first, then the one
    // waiting longest (oldest update) — not most-recently-touched first,
    // which buried aging tickets.
    .orderBy(
      sql`CASE ${supportTicketsTable.status} WHEN 'open' THEN 0 WHEN 'pending' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END`,
      sql`CASE ${supportTicketsTable.severity} WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END`,
      asc(supportTicketsTable.updatedAt),
    )
    .limit(limit)
    .offset(offset);
  const [[totalRow], [summary]] = await Promise.all([
    db.select({ total: count() }).from(supportTicketsTable)
      .where(conditions.length ? and(...conditions) : undefined),
    db.select({
      total: count(),
      open: sql<number>`count(*) filter (where ${supportTicketsTable.status} in ('open', 'pending'))::int`,
      highPriority: sql<number>`count(*) filter (where ${supportTicketsTable.severity} in ('high', 'urgent') and ${supportTicketsTable.status} in ('open', 'pending'))::int`,
      resolved: sql<number>`count(*) filter (where ${supportTicketsTable.status} in ('resolved', 'closed'))::int`,
      unassigned: sql<number>`count(*) filter (where ${supportTicketsTable.assignedTo} is null and ${supportTicketsTable.status} in ('open', 'pending'))::int`,
    }).from(supportTicketsTable),
  ]);
  return res.json({
    tickets: tickets.map((t) => ({ ...t, ...ticketAging(t) })),
    limit, offset, total: totalRow?.total ?? 0, summary,
  });
});

supportRouter.get("/admin/tickets/:id/messages", requirePermission("manage_support"), validateParams(z.object({ id: z.coerce.number().int().positive() })), async (req: any, res) => {
  const [ticket] = await db.select().from(supportTicketsTable).where(eq(supportTicketsTable.id, Number(req.params.id)));
  if (!ticket) return res.status(404).json({ error: "Ticket not found" });
  const messages = await getTicketMessages(ticket);
  return res.json({ ticket, messages });
});

supportRouter.post("/admin/tickets/:id/message", requirePermission("manage_support"), validateParams(z.object({ id: z.coerce.number().int().positive() })), validateBody(z.object({ message: z.string().min(1).max(5_000), fileId: z.number().int().positive().optional() })), async (req: any, res) => {
  const [ticket] = await db.select().from(supportTicketsTable).where(eq(supportTicketsTable.id, Number(req.params.id)));
  if (!ticket) return res.status(404).json({ error: "Ticket not found" });
  if (ticket.status === "closed" || ticket.status === "resolved") {
    return res.status(409).json({ error: "Reopen this ticket before replying" });
  }
  if (req.body.fileId !== undefined) {
    const attachment = await assertSupportAttachment(req.currentUser.id, req.body.fileId);
    if (!attachment.ok) return res.status(attachment.status).json({ error: attachment.error });
  }
  const message = await db.transaction(async (tx) => {
    const [created] = await tx.insert(supportMessagesTable).values({ ticketId: ticket.id, userId: req.currentUser.id, message: req.body.message, fileId: req.body.fileId ?? null }).returning();
    await tx.update(supportTicketsTable).set({ status: "pending", updatedAt: new Date() }).where(eq(supportTicketsTable.id, ticket.id));
    await tx.insert(adminLogsTable).values({
      adminId: req.currentUser.id, action: "support_reply_sent", targetType: "support_ticket",
      targetId: ticket.id, details: null,
    });
    return created;
  });
  const labeledMessage = { ...message, senderLabel: "QuillHive Support" };
  // Public contact/appeal/DMCA tickets are owned by the support-owner
  // account; the customer has no account to notify, so email the address
  // from their submission. Registered users get in-app + push + email via
  // the admin_action notification type (respecting their prefs).
  const [firstMessage] = await db.select({ message: supportMessagesTable.message, userId: supportMessagesTable.userId })
    .from(supportMessagesTable).where(eq(supportMessagesTable.ticketId, ticket.id))
    .orderBy(asc(supportMessagesTable.createdAt)).limit(1);
  const publicIntake = firstMessage && firstMessage.userId === ticket.userId
    && isPublicIntakeMessage(firstMessage.message);
  if (publicIntake) {
    const customerEmail = parsePublicIntakeEmail(firstMessage.message);
    if (customerEmail) {
      await sendEmail({
        to: customerEmail,
        subject: `Re: ${ticket.subject} — QuillHive Support`,
        // Only promise "reply to this email" when a monitored Reply-To
        // is configured; the default sender is a no-reply address.
        ...(process.env.SUPPORT_REPLY_TO ? { replyTo: process.env.SUPPORT_REPLY_TO } : {}),
        text: `${req.body.message}\n\n— QuillHive Support\n${process.env.SUPPORT_REPLY_TO ? "Reply to this email" : "Use the contact form"} at ${getAppUrl()}/contact if you need anything else.`,
        html: `<p>${escapeHtmlText(req.body.message).replace(/\n/g, "<br>")}</p><p>— QuillHive Support</p><p style="color:#666;font-size:12px">Need anything else? Use the contact form at <a href="${escapeHtmlAttr(`${getAppUrl()}/contact`)}">${escapeHtmlText(`${getAppUrl()}/contact`)}</a>.</p>`,
      }).catch(() => {});
    }
  } else {
    await notify({ userId: ticket.userId, actorId: req.currentUser.id, type: "admin_action", title: "Support replied", message: req.body.message.slice(0, 160), url: "/support" }).catch(() => {});
    emitToUser(ticket.userId, "support:message", { ticketId: ticket.id, message: labeledMessage });
  }
  emitToSupportTicket(ticket.id, "support:message", { ticketId: ticket.id, message: labeledMessage });
  return res.status(201).json(labeledMessage);
});

supportRouter.patch("/admin/tickets/:id", requirePermission("manage_support"), validateParams(z.object({ id: z.coerce.number().int().positive() })), validateBody(z.object({
  status: z.enum(["open", "pending", "resolved", "closed"]).optional(),
  assignedTo: z.number().int().positive().nullable().optional(),
}).refine((b) => b.status !== undefined || b.assignedTo !== undefined, { message: "Nothing to update" })), async (req: any, res) => {
  const [existing] = await db.select().from(supportTicketsTable).where(eq(supportTicketsTable.id, Number(req.params.id)));
  if (!existing) return res.status(404).json({ error: "Ticket not found" });
  if (req.body.status !== undefined && !canTransitionStatus(existing.status, req.body.status)) {
    return res.status(409).json({ error: `Cannot move a ${existing.status} ticket to ${req.body.status}. Reopen it first.` });
  }
  if (req.body.assignedTo != null) {
    // Only staff who can open the support inbox may own a ticket
    // (manage_support = admin/super_admin; moderators have no inbox access).
    const [assignee] = await db.select({ id: usersTable.id, role: usersTable.role })
      .from(usersTable)
      .where(and(eq(usersTable.id, req.body.assignedTo), eq(usersTable.isDeleted, false), eq(usersTable.isBanned, false)))
      .limit(1);
    if (!assignee || !["admin", "super_admin"].includes(assignee.role)) {
      return res.status(400).json({ error: "Tickets can only be assigned to an admin." });
    }
  }
  const ticket = await db.transaction(async (tx) => {
    const [updated] = await tx.update(supportTicketsTable).set({
      ...(req.body.status !== undefined ? { status: req.body.status } : {}),
      ...(req.body.assignedTo !== undefined
        ? { assignedTo: req.body.assignedTo, assignedAt: req.body.assignedTo === null ? null : new Date() }
        : {}),
      updatedAt: new Date(),
    }).where(eq(supportTicketsTable.id, existing.id)).returning();
    await tx.insert(adminLogsTable).values({
      adminId: req.currentUser.id,
      action: req.body.assignedTo !== undefined && req.body.status === undefined
        ? "support_ticket_assigned" : "support_ticket_status_changed",
      targetType: "support_ticket",
      targetId: updated.id,
      details: JSON.stringify({ from: existing.status, status: updated.status, assignedTo: updated.assignedTo }),
    });
    return updated;
  });
  emitToSupportTicket(ticket.id, "support:updated", { ticket });
  return res.json(ticket);
});

supportRouter.post("/tickets", preventSpam("support-tickets", { max: 5, windowMs: 60_000, contentField: "subject" }), validateBody(z.object({
  subject: z.string().min(3).max(180),
  message: z.string().min(1).max(5_000),
  category: z.enum(["bug", "abuse", "billing", "account", "upload", "general"]).optional(),
  severity: z.enum(["low", "normal", "high", "urgent"]).optional(),
  fileId: z.number().int().positive().optional(),
})), async (req: any, res) => {
  if (req.body.fileId !== undefined) {
    const attachment = await assertSupportAttachment(req.currentUser.id, req.body.fileId);
    if (!attachment.ok) return res.status(attachment.status).json({ error: attachment.error });
  }
  const [supportOwner] = await db.select({ id: usersTable.id }).from(usersTable)
    .where(and(
      eq(usersTable.role, "super_admin"),
      eq(usersTable.isDeleted, false),
      eq(usersTable.isBanned, false),
      // The official system account is also super_admin; tickets must
      // notify a human, not the bot.
      eq(usersTable.isOfficialAccount, false),
    ))
    .orderBy(asc(usersTable.id))
    .limit(1);
  if (!supportOwner) return res.status(503).json({ error: "Support is temporarily unavailable. Please try again later." });

  const { ticket, message } = await db.transaction(async (tx) => {
    const [createdTicket] = await tx.insert(supportTicketsTable).values({
      userId: req.currentUser.id,
      subject: req.body.subject,
      category: req.body.category ?? "general",
      severity: req.body.severity ?? "normal",
    }).returning();
    const [createdMessage] = await tx.insert(supportMessagesTable).values({
      ticketId: createdTicket.id,
      userId: req.currentUser.id,
      message: req.body.message,
      fileId: req.body.fileId ?? null,
    }).returning();
    return {
      ticket: createdTicket,
      message: {
        ...createdMessage,
        senderLabel: req.currentUser.displayName || req.currentUser.username || `User #${req.currentUser.id}`,
      },
    };
  });
  const { sendEmail } = await import("../email/email.service");
  const ownerEmail = process.env.OWNER_EMAIL;
  if (ownerEmail) {
    await sendEmail({
      to: ownerEmail,
      subject: `New QuillHive support message: ${req.body.subject ?? "No subject"}`,
      html: `
        <p><strong>From:</strong> ${escapeHtmlText(req.currentUser.email ?? "Anonymous")}</p>
        <p><strong>Subject:</strong> ${escapeHtmlText(req.body.subject ?? "")}</p>
        <p><strong>Message:</strong></p>
        <p>${escapeHtmlText(req.body.message)}</p>
      `,
    }).catch(() => {});
  }
  if (supportOwner && supportOwner.id !== req.currentUser.id) {
    void notify({
      userId: supportOwner.id,
      actorId: req.currentUser.id,
      type: "system",
      title: "New support ticket",
      message: `${req.currentUser.displayName ?? req.currentUser.username ?? "A member"}: ${req.body.subject}`,
      url: "/support",
    }).catch(() => {});
  }
  emitToUser(req.currentUser.id, "support:message", { ticket, message });
  return res.status(201).json({ ticket, message });
});

supportRouter.get("/tickets/:id/messages", validateParams(z.object({ id: z.coerce.number().int().positive() })), async (req: any, res) => {
  const [ticket] = await db.select().from(supportTicketsTable).where(and(eq(supportTicketsTable.id, Number(req.params.id)), eq(supportTicketsTable.userId, req.currentUser.id)));
  if (!ticket) return res.status(404).json({ error: "Ticket not found" });
  const messages = await getTicketMessages(ticket);
  return res.json({ ticket, messages });
});

supportRouter.patch("/tickets/:id/status", validateParams(z.object({ id: z.coerce.number().int().positive() })), validateBody(z.object({
  status: z.enum(["open", "closed"]),
})), async (req: any, res) => {
  const [ticket] = await db.select().from(supportTicketsTable)
    .where(and(eq(supportTicketsTable.id, Number(req.params.id)), eq(supportTicketsTable.userId, req.currentUser.id)));
  if (!ticket) return res.status(404).json({ error: "Ticket not found" });
  if (ticket.status === req.body.status) return res.json({ ticket });
  if (!canOwnerTransitionStatus(ticket.status, req.body.status)) {
    return res.status(409).json({ error: `A ${ticket.status} ticket cannot be moved to ${req.body.status}.` });
  }
  const [updated] = await db.update(supportTicketsTable)
    .set({ status: req.body.status, updatedAt: new Date() })
    .where(eq(supportTicketsTable.id, ticket.id))
    .returning();
  return res.json({ ticket: updated });
});

supportRouter.post("/tickets/:id/message", validateParams(z.object({ id: z.coerce.number().int().positive() })), preventSpam("support-messages", { max: 20, windowMs: 60_000, contentField: "message" }), validateBody(z.object({
  message: z.string().min(1).max(5_000),
  fileId: z.number().int().positive().optional(),
})), async (req: any, res) => {
  const [ticket] = await db.select().from(supportTicketsTable).where(and(eq(supportTicketsTable.id, Number(req.params.id)), eq(supportTicketsTable.userId, req.currentUser.id)));
  if (!ticket) return res.status(404).json({ error: "Ticket not found" });
  if (statusAfterOwnerReply(ticket.status) === null) {
    return res.status(409).json({ error: "This ticket is closed. Please create a new ticket if you still need help." });
  }
  if (req.body.fileId !== undefined) {
    const attachment = await assertSupportAttachment(req.currentUser.id, req.body.fileId);
    if (!attachment.ok) return res.status(attachment.status).json({ error: attachment.error });
  }
  const [message] = await db.insert(supportMessagesTable).values({
    ticketId: ticket.id,
    userId: req.currentUser.id,
    message: req.body.message,
    fileId: req.body.fileId ?? null,
  }).returning();
  const labeledMessage = {
    ...message,
    senderLabel: req.currentUser.displayName || req.currentUser.username || `User #${req.currentUser.id}`,
  };
  await db.update(supportTicketsTable)
    .set({ status: statusAfterOwnerReply(ticket.status) ?? "open", updatedAt: new Date() })
    .where(eq(supportTicketsTable.id, ticket.id));
  const [supportOwner] = await db.select({ id: usersTable.id }).from(usersTable)
    .where(and(
      eq(usersTable.role, "super_admin"),
      eq(usersTable.isDeleted, false),
      eq(usersTable.isBanned, false),
      eq(usersTable.isOfficialAccount, false),
    ))
    .orderBy(asc(usersTable.id))
    .limit(1);
  if (supportOwner && supportOwner.id !== req.currentUser.id) {
    void notify({ userId: supportOwner.id, actorId: req.currentUser.id, type: "system", title: "Support ticket updated", message: `${req.currentUser.displayName ?? req.currentUser.username ?? "A member"} replied to ${ticket.subject}`, url: "/admin" }).catch(() => {});
  }
  emitToSupportTicket(ticket.id, "support:message", { ticketId: ticket.id, message: labeledMessage });
  emitToUser(req.currentUser.id, "support:message", { ticketId: ticket.id, message: labeledMessage });
  return res.status(201).json(labeledMessage);
});

supportRouter.post("/report", preventSpam("reports", { max: 8, windowMs: 60_000, contentField: "reason" }), validateBody(z.object({
  targetType: z.enum(["post", "comment", "user", "message", "job", "upload", "group", "library_entry", "series", "chain", "service", "portfolio_item", "other"]),
  targetId: z.number().int().positive(),
  reason: z.string().min(3).max(1_000),
  details: z.string().max(2_000).optional(),
  category: z.enum(["scam_fraud", "spam", "harassment", "csam", "self_harm", "violence", "ip_violation", "impersonation", "misinfo", "other"]).optional(),
  severity: z.enum(["low", "normal", "high", "urgent"]).optional(),
})), async (req: any, res) => {
  // Target validation: exists, not the reporter's own content, and for
  // DM messages the reporter must be a conversation participant (so a
  // report cannot be used to probe/enumerate other people's messages).
  // Evidence is preserved: blocking never deletes messages, and staff
  // can still read a reported message after a block.
  {
    const { targetType, targetId } = req.body;
    let ownerId: number | null = null;
    let exists = false;
    if (targetType === "user") {
      const [row] = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, targetId));
      exists = Boolean(row); ownerId = row?.id ?? null;
    } else if (targetType === "post") {
      const [row] = await db.select({ authorId: postsTable.authorId }).from(postsTable).where(eq(postsTable.id, targetId));
      exists = Boolean(row); ownerId = row?.authorId ?? null;
    } else if (targetType === "comment") {
      const [row] = await db.select({ authorId: commentsTable.authorId }).from(commentsTable).where(eq(commentsTable.id, targetId));
      exists = Boolean(row); ownerId = row?.authorId ?? null;
    } else if (targetType === "job") {
      const [row] = await db.select({ authorId: jobsTable.authorId }).from(jobsTable).where(eq(jobsTable.id, targetId));
      exists = Boolean(row); ownerId = row?.authorId ?? null;
    } else if (targetType === "upload") {
      const [row] = await db.select({ ownerId: uploadedFilesTable.ownerId }).from(uploadedFilesTable).where(eq(uploadedFilesTable.id, targetId));
      exists = Boolean(row); ownerId = row?.ownerId ?? null;
    } else if (targetType === "message") {
      const [row] = await db.select({ senderId: messagesTable.senderId, conversationId: messagesTable.conversationId })
        .from(messagesTable).where(eq(messagesTable.id, targetId));
      exists = Boolean(row); ownerId = row?.senderId ?? null;
      if (row && !["moderator", "admin", "super_admin"].includes(req.currentUser.role)) {
        const [participation] = await db.select({ id: conversationParticipantsTable.id })
          .from(conversationParticipantsTable)
          .where(and(eq(conversationParticipantsTable.conversationId, row.conversationId),
            eq(conversationParticipantsTable.userId, req.currentUser.id)));
        if (!participation) return res.status(403).json({ error: "You can only report messages in your own conversations." });
      }
    } else if (targetType === "group") {
      const [row] = await db.select({ ownerId: groupsTable.creatorId }).from(groupsTable).where(eq(groupsTable.id, targetId));
      exists = Boolean(row); ownerId = row?.ownerId ?? null;
    } else if (targetType === "library_entry") {
      const [row] = await db.select({ ownerId: libraryEntriesTable.authorId }).from(libraryEntriesTable).where(eq(libraryEntriesTable.id, targetId));
      exists = Boolean(row); ownerId = row?.ownerId ?? null;
    } else if (targetType === "series") {
      const [row] = await db.select({ ownerId: seriesTable.userId }).from(seriesTable).where(eq(seriesTable.id, targetId));
      exists = Boolean(row); ownerId = row?.ownerId ?? null;
    } else if (targetType === "chain") {
      const [row] = await db.select({ ownerId: chainsTable.creatorId }).from(chainsTable).where(eq(chainsTable.id, targetId));
      exists = Boolean(row); ownerId = row?.ownerId ?? null;
    } else if (targetType === "service") {
      const [row] = await db.select({ ownerId: serviceListingsTable.creatorId }).from(serviceListingsTable).where(eq(serviceListingsTable.id, targetId));
      exists = Boolean(row); ownerId = row?.ownerId ?? null;
    } else if (targetType === "portfolio_item") {
      const [row] = await db.select({ ownerId: portfolioItemsTable.userId }).from(portfolioItemsTable).where(eq(portfolioItemsTable.id, targetId));
      exists = Boolean(row); ownerId = row?.ownerId ?? null;
    } else {
      exists = true; // "other" has no resolvable target row
    }
    const verdict = validateReportTarget({
      targetType, targetId, reporterId: req.currentUser.id, ownerId, exists,
    });
    if (!verdict.ok) return res.status(verdict.status).json({ error: verdict.error });
    const [duplicate] = await db.select().from(reportsTable).where(and(
      eq(reportsTable.reporterId, req.currentUser.id),
      eq(reportsTable.targetType, targetType),
      eq(reportsTable.targetId, targetId),
      eq(reportsTable.status, "pending"),
    )).limit(1);
    if (duplicate) return res.status(200).json({ ...duplicate, duplicate: true });
  }
  const category = req.body.category ?? "other";
  const details = typeof req.body.details === "string" ? req.body.details.trim() : "";
  // Auto-route critical categories to urgent priority
  const autoPriority = category === "csam" || category === "self_harm" || category === "violence"
    ? "urgent"
    : category === "harassment" || category === "impersonation"
      ? "high"
      : (req.body.severity ?? "normal");
  const [report] = await db.insert(reportsTable).values({
    reporterId: req.currentUser.id,
    targetType: req.body.targetType,
    targetId: req.body.targetId,
    reason: `[${req.body.severity ?? "normal"}] ${req.body.reason}${details ? `: ${details}` : ""}`,
    category,
    priority: autoPriority,
    status: "pending",
  }).returning();
  res.status(201).json(report);

  if (category === "scam_fraud") {
    const admins = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(and(inArray(usersTable.role, ["admin", "super_admin"]), eq(usersTable.isOfficialAccount, false), eq(usersTable.isDeleted, false)));
    await Promise.all(admins.map((admin) => notify({
      userId: admin.id,
      actorId: 0,
      type: "admin_alert",
      title: "Scam report needs review",
      message: `A user reported ${req.body.targetType} #${req.body.targetId} for scam/fraud.`,
      url: "/admin?tab=content",
    })));
    if (process.env.OWNER_EMAIL) {
      await sendEmail({
        to: process.env.OWNER_EMAIL,
        subject: "🚨 Scam report on QuillHive — needs review",
        html: `<p>A user reported ${escapeHtmlText(req.body.targetType)} #${escapeHtmlText(req.body.targetId)} for scam/fraud.</p><p>Details: ${escapeHtmlText(details || "No additional details provided.")}</p><p><a href="${escapeHtmlAttr(`${getAppUrl()}/admin`)}">Review now →</a></p>`,
        text: `A user reported ${req.body.targetType} #${req.body.targetId} for scam/fraud. Details: ${details || "No additional details provided."}`,
      });
    }
  }

  // Fire-and-forget AI content moderation - does not block the response
  (async () => {
    try {
      const apiKey = process.env.ANTHROPIC_API_KEY;
      if (!apiKey) return;

      // Fetch the reported content if it's a post
      if (req.body.targetType !== 'post') return;
      const { postsTable } = await import('@workspace/db/schema');
      const { eq } = await import('drizzle-orm');
      const [post] = await db
        .select({ title: postsTable.title, content: postsTable.content })
        .from(postsTable)
        .where(eq(postsTable.id, req.body.targetId))
        .limit(1);
      if (!post) return;

      const excerpt = (post.content ?? '').slice(0, 500);
      const prompt = `You are a content moderation assistant for QuillHive, a creative writing platform.
Review this content and respond with ONLY a JSON object, no extra text:
{ "flagged": boolean, "severity": "low" | "medium" | "high", "reason": string }

Content to review: ${post.title ?? '(untitled)'} - ${excerpt}`;

      const response = await fetch('https://api.anthropic.com/v1/messages', {
        signal: AbortSignal.timeout(15_000),
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'claude-3-5-haiku-20241022',
          max_tokens: 256,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (!response.ok) return;

      const data = await response.json() as any;
      const text = data.content?.[0]?.text ?? '';
      const aiFlag = JSON.parse(text) as { flagged: boolean; severity: string; reason: string };

      if (aiFlag.flagged && aiFlag.severity === 'high') {
        const { eq: eqDrizzle } = await import('drizzle-orm');
        await db
          .update(reportsTable)
          .set({ reason: `[AI:HIGH] ${aiFlag.reason} | Original: ${report.reason}` })
          .where(eqDrizzle(reportsTable.id, report.id));
        logger.warn({ reportId: report.id, aiFlag }, 'AI flagged report as high severity');
      }
    } catch (err) {
      // Swallow all errors - AI flagging must never break the report submission
      logger.warn({ err }, 'AI content flagging failed silently');
    }
  })();
  return;
});

supportRouter.get("/safety", async (req: any, res) => {
  const [prefs] = await db.select().from(safetyPreferencesTable).where(eq(safetyPreferencesTable.userId, req.currentUser.id));
  return res.json(prefs ? {
    mutedWords: JSON.parse(prefs.mutedWords),
    blockedUserIds: JSON.parse(prefs.blockedUserIds),
    contentFilter: prefs.contentFilter,
  } : { mutedWords: [], blockedUserIds: [], contentFilter: "standard" });
});

supportRouter.put("/safety", validateBody(z.object({
  mutedWords: z.array(z.string().min(1).max(60)).max(100).optional(),
  blockedUserIds: z.array(z.number().int().positive()).max(500).optional(),
  contentFilter: z.enum(["off", "standard", "strict"]).optional(),
})), async (req: any, res) => {
  const existing = await db.select().from(safetyPreferencesTable).where(eq(safetyPreferencesTable.userId, req.currentUser.id));
  // Partial update: omitted fields keep their stored values (previously
  // omitting blockedUserIds silently wiped the user's block list).
  const parseList = (value: string | undefined) => {
    try { const parsed = JSON.parse(value ?? "[]"); return Array.isArray(parsed) ? parsed : []; }
    catch { return []; }
  };
  const merged = mergeSafetyPreferences(
    existing[0] ? {
      mutedWords: parseList(existing[0].mutedWords),
      blockedUserIds: parseList(existing[0].blockedUserIds),
      contentFilter: existing[0].contentFilter,
    } : null,
    req.body,
  );
  const values = {
    userId: req.currentUser.id,
    mutedWords: JSON.stringify(merged.mutedWords),
    blockedUserIds: JSON.stringify(merged.blockedUserIds),
    contentFilter: merged.contentFilter,
    updatedAt: new Date(),
  };
  const [prefs] = existing.length
    ? await db.update(safetyPreferencesTable).set(values).where(eq(safetyPreferencesTable.userId, req.currentUser.id)).returning()
    : await db.insert(safetyPreferencesTable).values(values).returning();
  return res.json({
    mutedWords: JSON.parse(prefs.mutedWords),
    blockedUserIds: JSON.parse(prefs.blockedUserIds),
    contentFilter: prefs.contentFilter,
  });
});