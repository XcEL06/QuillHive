import { Request, Response } from "express";
import { getSessionUserId } from "../../lib/auth";
import * as MessagingService from "./messaging.service";
import { MESSAGE_EDIT_WINDOW_ERROR } from "./messaging.logic";

function getViewerId(req: Request): number | null {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return null;
  return getSessionUserId(auth.slice(7));
}

export const getConversations = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const paginated = req.query.limit !== undefined || req.query.offset !== undefined;
  const result = await MessagingService.getConversations(viewerId,
    paginated ? { limit: req.query.limit, offset: req.query.offset } : {});
  if (paginated && !Array.isArray(result)) {
    res.setHeader("X-Has-More", String(result.hasMore));
    return res.json(result);
  }
  return res.json(result);
};

export const getMessageRequests = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  return res.json(await MessagingService.getMessageRequests(viewerId));
};

export const startConversation = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const { userId: targetUserId } = req.body;
  if (!targetUserId) return res.status(400).json({ error: "userId is required" });
  const targetId = Number(targetUserId);

  try {
    const result = await MessagingService.startConversation(viewerId, targetId, req.body.context);
    return res.json(result);
  } catch (error: any) {
    if (error?.message === "Forbidden") return res.status(403).json({ error: "You cannot start this conversation." });
    if (error?.message === "Not found") return res.status(404).json({ error: "User or context not found." });
    if (error?.message === "RateLimited") return res.status(429).json({ error: "You have too many unanswered message requests. Please wait for replies before starting more." });
    throw error;
  }
};

export const respondToMessageRequest = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const result = await MessagingService.respondToMessageRequest(
      Number(req.params.conversationId),
      viewerId,
      req.body.action,
    );
    return res.json(result);
  } catch (error: any) {
    if (error?.message === "Not found") return res.status(404).json({ error: error.message });
    if (error?.message === "Forbidden") return res.status(403).json({ error: "This message request is no longer available." });
    throw error;
  }
};

export const getConversationMessages = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const convId = parseInt(req.params.conversationId);
  try {
    const paginated = req.query.before !== undefined || req.query.limit !== undefined;
    const messages = await MessagingService.getConversationMessages(convId, viewerId,
      paginated ? { before: req.query.before, limit: req.query.limit } : {});
    return res.json(messages);
  } catch (e: any) {
    if (e.message === "Forbidden") return res.status(403).json({ error: "Forbidden" });
    if (e.message === "RequestPending") return res.status(403).json({ error: "Accept this message request to view the conversation." });
    throw e;
  }
};

export const getUnreadCount = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const count = await MessagingService.getUnreadMessageCount(viewerId);
  return res.json({ count });
};

export const sendMessage = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const { recipientId, conversationId, content, clientMessageId } = req.body;
  if (!content) return res.status(400).json({ error: "Content is required" });
  try {
    const message = await MessagingService.sendMessage(viewerId, { conversationId, recipientId, content, clientMessageId });
    return res.status(201).json(message);
  } catch (error: any) {
    if (error?.message === "Forbidden") return res.status(403).json({ error: "Forbidden" });
    if (error?.message === "RequestPending") return res.status(403).json({ error: "This conversation is awaiting acceptance." });
    if (error?.message === "InvalidContent") return res.status(400).json({ error: "Message cannot be empty." });
    if (error?.message === "Not found") return res.status(404).json({ error: "This user is no longer available." });
    if (error?.message === "RateLimited") return res.status(429).json({ error: "You have too many unanswered message requests." });
    throw error;
  }
};

export const markConversationSeen = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req) ?? (req as any).currentUser?.id;
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const convId = Number(req.params.conversationId);

  try {
    const result = await MessagingService.markConversationSeen(convId, viewerId);
    return res.json(result);
  } catch (e: any) {
    if (e.message === "Forbidden") return res.status(403).json({ error: "Forbidden" });
    if (e.message === "RequestPending") return res.status(403).json({ error: "Accept this message request first." });
    throw e;
  }
};

export const getPaymentProposals = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  try {
    return res.json(await MessagingService.getPaymentProposals(Number(req.params.conversationId), viewerId));
  } catch (error: any) {
    if (error?.message === "Forbidden") return res.status(403).json({ error: "Forbidden" });
    if (error?.message === "RequestPending") return res.status(403).json({ error: "Accept this message request first." });
    if (error?.message === "InvalidTransition") return res.status(409).json({ error: "This proposal has already been resolved." });
    throw error;
  }
};

export const createPaymentProposal = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const result = await MessagingService.createPaymentProposal({ conversationId: Number(req.params.conversationId), proposerId: viewerId, ...req.body });
    for (const recipientId of result.recipientIds) {
      const { notify } = await import("../notifications/notification.service");
      void notify({ userId: recipientId, actorId: viewerId, type: "system", title: "Payment terms proposed", message: `${req.body.currency} ${req.body.amount} was proposed for this conversation.`, url: `/messages?conv=${req.params.conversationId}` });
    }
    const { emitToConversation } = await import("../../lib/socket");
    emitToConversation(Number(req.params.conversationId), "payment:proposal", result.proposal);
    return res.status(201).json(result.proposal);
  } catch (error: any) {
    if (error?.message === "Forbidden") return res.status(403).json({ error: "Forbidden" });
    if (error?.message === "RequestPending") return res.status(403).json({ error: "Accept this message request first." });
    if (typeof error?.message === "string" && error.message.startsWith("InvalidProposal:")) {
      return res.status(400).json({ error: error.message.slice("InvalidProposal:".length) });
    }
    throw error;
  }
};

export const updatePaymentProposal = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  try {
    return res.json(await MessagingService.updatePaymentProposal(Number(req.params.proposalId), viewerId, req.body.status, Number(req.params.conversationId)));
  } catch (error: any) {
    if (error?.message === "Forbidden") return res.status(403).json({ error: "Forbidden" });
    if (error?.message === "Not found") return res.status(404).json({ error: error.message });
    if (error?.message === "RequestPending") return res.status(403).json({ error: "Accept this message request first." });
    if (error?.message === "InvalidTransition") return res.status(409).json({ error: "This proposal has already been resolved." });
    throw error;
  }
};


function messageActionError(res: Response, error: any) {
  if (error?.message === "Forbidden") return res.status(403).json({ error: "Forbidden" });
  if (error?.message === "RequestPending") return res.status(403).json({ error: "Accept this message request first." });
  if (error?.message === "Not found") return res.status(404).json({ error: "Message not found" });
  if (error?.message === "InvalidContent") return res.status(400).json({ error: "Message cannot be empty or over 5,000 characters." });
  if (error?.message === "InvalidReaction") return res.status(400).json({ error: "Unsupported reaction" });
  if (error?.message === "EditWindowExpired") return res.status(403).json({ error: MESSAGE_EDIT_WINDOW_ERROR });
  throw error;
}

export const editMessage = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  try {
    return res.json(await MessagingService.editMessage(
      Number(req.params.conversationId), Number(req.params.messageId), viewerId, req.body?.content,
    ));
  } catch (error: any) { return messageActionError(res, error); }
};

export const deleteMessage = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  try {
    return res.json(await MessagingService.deleteMessage(
      Number(req.params.conversationId), Number(req.params.messageId), viewerId,
    ));
  } catch (error: any) { return messageActionError(res, error); }
};

export const reactToMessage = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  try {
    return res.json(await MessagingService.toggleMessageReaction(
      Number(req.params.conversationId), Number(req.params.messageId), viewerId, req.body?.reaction,
    ));
  } catch (error: any) { return messageActionError(res, error); }
};
