import { Request, Response } from "express";
import { getSessionUserId } from "../../lib/auth";
import * as CollaborationService from "./collaboration.service";
import { isValidSplit } from "../payments/money.logic";
import { db } from "@workspace/db";
import { projectDraftsTable } from "@workspace/db/schema";
import { and, desc, eq } from "drizzle-orm";
import { isPositiveIntegerId } from "./roomActivity.logic";

function splitError(splitSuggestion: unknown): string | null {
  if (splitSuggestion === undefined) return null;
  if (
    typeof splitSuggestion !== "object" || splitSuggestion === null || Array.isArray(splitSuggestion)
    || Object.values(splitSuggestion).some(value => typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100)
  ) return "splitSuggestion must map names to percentages from 0 to 100";
  if (!isValidSplit(splitSuggestion as Record<string, number>)) {
    return "splitSuggestion percentages must add up to 100";
  }
  return null;
}

function getViewerId(req: Request): number | null {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return null;
  return getSessionUserId(auth.slice(7));
}

export const sendRequest = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const { receiverId, message } = req.body ?? {};
  if (!isPositiveIntegerId(receiverId)) return res.status(400).json({ error: "Choose who you want to collaborate with first." });
  if (receiverId === viewerId) return res.status(400).json({ error: "You cannot send a collaboration request to yourself." });

  if (typeof message !== "string" || !message.trim() || message.trim().length > 2_000) {
    return res.status(400).json({ error: "Message must be 1 to 2,000 characters" });
  }
  try {
    const result = await CollaborationService.sendCollaborationRequest(viewerId, receiverId, message);
    return res.status(result.duplicate ? 200 : 201).json(result);
  } catch (e: any) {
    if (e.message === "Forbidden") return res.status(403).json({ error: "You cannot send a collaboration request to this user." });
    if (e.message === "Not found") return res.status(404).json({ error: "User not found" });
    if (e.message === "InvalidContent") return res.status(400).json({ error: "Message must be 1 to 2,000 characters" });
    throw e;
  }
};

export const getReceivedRequests = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const requests = await CollaborationService.getReceivedRequests(viewerId);
  return res.json(requests);
};

export const getSentRequests = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const requests = await CollaborationService.getSentRequests(viewerId);
  return res.json(requests);
};

export const updateRequest = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.requestId);
  if (!isPositiveIntegerId(id)) return res.status(400).json({ error: "Invalid request id" });
  const { status } = req.body ?? {};
  if (!["accepted", "rejected"].includes(status)) {
    return res.status(400).json({ error: "status must be accepted or rejected" });
  }
  try {
    const result = await CollaborationService.updateRequestStatus(id, viewerId, status);
    if (!result) return res.status(404).json({ error: "Request not found" });
    return res.json(result);
  } catch (e: any) {
    if (e.message === "Forbidden") return res.status(403).json({ error: "You cannot answer this collaboration request." });
    if (e.message === "RequestPending") return res.status(409).json({ error: "Accept the message request first, then retry." });
    if (e.message === "RequestResolved") return res.status(409).json({ error: "This collaboration request has already been answered." });
    throw e;
  }
};

export const getRooms = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  return res.json(await CollaborationService.getRooms(viewerId));
};

export const createRoom = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const { requestId, title, brief, splitSuggestion } = req.body ?? {};
  if (!Number.isInteger(requestId) || typeof title !== "string" || !title.trim()) return res.status(400).json({ error: "requestId and title are required" });
  if (title.length > 200) return res.status(400).json({ error: "Title must be 200 characters or fewer" });
  if (brief !== undefined && (typeof brief !== "string" || brief.length > 20_000)) return res.status(400).json({ error: "Brief must be 20,000 characters or fewer" });
  const createSplitError = splitError(splitSuggestion);
  if (createSplitError) return res.status(400).json({ error: createSplitError });
  const result = await CollaborationService.createRoom(viewerId, {
    requestId,
    title: title.trim(),
    ...(brief === undefined ? {} : { brief }),
    ...(splitSuggestion === undefined ? {} : { splitSuggestion }),
  });
  if (result.kind === "missing") return res.status(404).json({ error: "Accepted collaboration request not found" });
  if (result.kind === "forbidden") return res.status(403).json({ error: "Forbidden" });
  return res.status(result.kind === "created" ? 201 : 200).json(result.room);
};

export const updateRoom = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const { title, brief, splitSuggestion, status } = req.body ?? {};
  if (title !== undefined && (typeof title !== "string" || !title.trim() || title.length > 200)) {
    return res.status(400).json({ error: "Title must be 1 to 200 characters" });
  }
  if (brief !== undefined && (typeof brief !== "string" || brief.length > 20_000)) {
    return res.status(400).json({ error: "Brief must be 20,000 characters or fewer" });
  }
  const updateSplitError = splitError(splitSuggestion);
  if (updateSplitError) return res.status(400).json({ error: updateSplitError });
  if (status !== undefined && !["completed", "cancelled"].includes(status)) {
    return res.status(400).json({ error: "status must be completed or cancelled" });
  }
  if (title === undefined && brief === undefined && splitSuggestion === undefined && status === undefined) {
    return res.status(400).json({ error: "No workspace updates provided" });
  }
  const roomId = parseInt(req.params.roomId);
  if (!isPositiveIntegerId(roomId)) return res.status(400).json({ error: "Invalid room id" });
  const result = await CollaborationService.updateRoom(viewerId, roomId, {
    ...(title === undefined ? {} : { title: title.trim() }),
    ...(brief === undefined ? {} : { brief }),
    ...(splitSuggestion === undefined ? {} : { splitSuggestion }),
    ...(status === undefined ? {} : { status }),
  });
  if (result.kind === "missing") return res.status(404).json({ error: "Room not found" });
  if (result.kind === "conflict") return res.status(409).json({ error: "This workspace is closed" });
  if (result.kind === "forbidden") return res.status(403).json({ error: "Forbidden" });
  return res.json(result.room);
};


// ── Smart Project drafts (persisted planning documents; no escrow held) ─────
function validateDraft(body: any): { error: string } | { value: any } {
  const title = typeof body?.title === "string" ? body.title.trim().slice(0, 200) : "";
  const currency = typeof body?.currency === "string" && body.currency.length === 3
    ? body.currency.toUpperCase() : "USD";
  const totalBudget = body?.totalBudget == null ? null : Number(body.totalBudget);
  if (totalBudget !== null && (!Number.isFinite(totalBudget) || totalBudget < 0)) {
    return { error: "totalBudget must be a non-negative number" };
  }
  const milestones = Array.isArray(body?.milestones) ? body.milestones.slice(0, 20).map((m: any) => ({
    title: typeof m?.title === "string" ? m.title.slice(0, 200) : "",
    description: typeof m?.description === "string" ? m.description.slice(0, 2000) : "",
    amount: m?.amount == null || m?.amount === "" ? null : Number(m.amount),
  })) : [];
  if (milestones.some((m: any) => m.amount !== null && (!Number.isFinite(m.amount) || m.amount < 0))) {
    return { error: "Milestone amounts must be non-negative numbers" };
  }
  const collaborators = Array.isArray(body?.collaborators) ? body.collaborators.slice(0, 20).map((c: any) => ({
    displayName: typeof c?.displayName === "string" ? c.displayName.slice(0, 120) : "",
    share: Number(c?.share),
  })) : [];
  if (collaborators.length > 0) {
    const split: Record<string, number> = {};
    collaborators.forEach((c: any, i: number) => { split[c.displayName || `collaborator-${i}`] = c.share; });
    if (!isValidSplit(split)) return { error: "Collaborator shares must add up to 100" };
  }
  return { value: { title, currency, totalBudget, milestones, collaborators } };
}

export const listProjectDrafts = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const drafts = await db.select().from(projectDraftsTable)
    .where(eq(projectDraftsTable.ownerId, viewerId))
    .orderBy(desc(projectDraftsTable.updatedAt))
    .limit(50);
  return res.json({ drafts });
};

export const createProjectDraft = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const validated = validateDraft(req.body ?? {});
  if ("error" in validated) return res.status(400).json({ error: validated.error });
  const [draft] = await db.insert(projectDraftsTable)
    .values({ ownerId: viewerId, ...validated.value })
    .returning();
  return res.status(201).json({ draft });
};

export const updateProjectDraft = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.draftId);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid draft id" });
  const validated = validateDraft(req.body ?? {});
  if ("error" in validated) return res.status(400).json({ error: validated.error });
  const [draft] = await db.update(projectDraftsTable)
    .set({ ...validated.value, updatedAt: new Date() })
    .where(and(eq(projectDraftsTable.id, id), eq(projectDraftsTable.ownerId, viewerId)))
    .returning();
  if (!draft) return res.status(404).json({ error: "Draft not found" });
  return res.json({ draft });
};

export const deleteProjectDraft = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.draftId);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid draft id" });
  const deleted = await db.delete(projectDraftsTable)
    .where(and(eq(projectDraftsTable.id, id), eq(projectDraftsTable.ownerId, viewerId)))
    .returning({ id: projectDraftsTable.id });
  if (deleted.length === 0) return res.status(404).json({ error: "Draft not found" });
  return res.json({ ok: true });
};

export const getRoom = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const roomId = parseInt(req.params.roomId);
  if (!Number.isInteger(roomId) || roomId <= 0) return res.status(400).json({ error: "Invalid room id" });
  const result = await CollaborationService.getRoom(viewerId, roomId);
  if (result.kind === "missing") return res.status(404).json({ error: "Room not found" });
  if (result.kind === "forbidden") return res.status(403).json({ error: "Forbidden" });
  return res.json(result.room);
};

export const inviteToJob = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const { jobId, userId, username, message } = req.body ?? {};
  if (!Number.isInteger(jobId) || jobId <= 0) return res.status(400).json({ error: "jobId is required" });
  if (!Number.isInteger(userId) && !(typeof username === "string" && username.trim())) {
    return res.status(400).json({ error: "userId or username is required" });
  }
  if (message !== undefined && (typeof message !== "string" || message.length > 500)) {
    return res.status(400).json({ error: "message must be 500 characters or fewer" });
  }
  const result = await CollaborationService.inviteToJob(viewerId, {
    jobId,
    ...(Number.isInteger(userId) ? { userId } : {}),
    ...(typeof username === "string" ? { username } : {}),
    ...(typeof message === "string" ? { message } : {}),
  });
  switch (result.kind) {
    case "job_missing": return res.status(404).json({ error: "Job not found" });
    case "user_missing": return res.status(404).json({ error: "User not found" });
    case "forbidden": return res.status(403).json({ error: "Only the job author can invite people to it" });
    case "job_unavailable": return res.status(409).json({ error: "This job is not open for applications" });
    case "self": return res.status(400).json({ error: "You cannot invite yourself" });
    case "already_applied": return res.status(409).json({ error: "That user has already applied", status: result.status });
    default: return res.status(201).json({ ok: true, job: result.job, invitedUser: result.invitedUser });
  }
};

/* ── Room activity: members / messages / tasks ─────────────────────────── */

function roomAccessError(res: Response, kind: string) {
  if (kind === "missing") return res.status(404).json({ error: "Room not found" });
  if (kind === "conflict") return res.status(409).json({ error: "This room is closed" });
  return res.status(403).json({ error: "Forbidden" });
}

function parseRoomId(req: Request, res: Response): number | null {
  const roomId = parseInt(req.params.roomId);
  if (!Number.isInteger(roomId) || roomId <= 0) {
    res.status(400).json({ error: "Invalid room id" });
    return null;
  }
  return roomId;
}

export const getRoomMembers = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const roomId = parseRoomId(req, res);
  if (roomId === null) return;
  const result = await CollaborationService.getRoomMembers(viewerId, roomId);
  if (result.kind !== "ok") return roomAccessError(res, result.kind);
  return res.json({ members: result.members });
};

export const addRoomMember = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const roomId = parseRoomId(req, res);
  if (roomId === null) return;
  const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  if (!username) return res.status(400).json({ error: "username is required" });
  const result = await CollaborationService.addRoomMember(viewerId, roomId, username);
  switch (result.kind) {
    case "user_missing": return res.status(404).json({ error: "User not found" });
    case "full": return res.status(409).json({ error: "This room is full" });
    case "blocked": return res.status(403).json({ error: "You cannot add this user" });
    case "exists": return res.json({ ok: true, alreadyMember: true, member: result.member });
    case "added": return res.status(201).json({ ok: true, member: result.member, members: result.members });
    default: return roomAccessError(res, result.kind);
  }
};

export const getRoomMessages = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const roomId = parseRoomId(req, res);
  if (roomId === null) return;
  const result = await CollaborationService.listRoomMessages(viewerId, roomId, {
    before: req.query.before,
    limit: req.query.limit,
  });
  if (result.kind !== "ok") return roomAccessError(res, result.kind);
  return res.json({ messages: result.messages, hasMore: result.hasMore, nextCursor: result.nextCursor });
};

export const postRoomMessage = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const roomId = parseRoomId(req, res);
  if (roomId === null) return;
  const result = await CollaborationService.postRoomMessage(viewerId, roomId, req.body?.content);
  if (result.kind === "invalid") return res.status(400).json({ error: result.error });
  if (result.kind !== "created") return roomAccessError(res, result.kind);
  return res.status(201).json({ message: result.message });
};

export const getRoomTasks = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const roomId = parseRoomId(req, res);
  if (roomId === null) return;
  const result = await CollaborationService.listRoomTasks(viewerId, roomId);
  if (result.kind !== "ok") return roomAccessError(res, result.kind);
  return res.json({ tasks: result.tasks });
};

export const createRoomTask = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const roomId = parseRoomId(req, res);
  if (roomId === null) return;
  const result = await CollaborationService.createRoomTask(viewerId, roomId, {
    title: req.body?.title,
    assigneeId: req.body?.assigneeId,
  });
  if (result.kind === "invalid") return res.status(400).json({ error: result.error });
  if (result.kind === "full") return res.status(409).json({ error: "This room has reached its task limit" });
  if (result.kind !== "created") return roomAccessError(res, result.kind);
  return res.status(201).json({ task: result.task });
};

export const updateRoomTask = async (req: Request, res: Response) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const roomId = parseRoomId(req, res);
  if (roomId === null) return;
  const taskId = parseInt(req.params.taskId);
  if (!Number.isInteger(taskId) || taskId <= 0) return res.status(400).json({ error: "Invalid task id" });
  const result = await CollaborationService.updateRoomTask(viewerId, roomId, taskId, {
    title: req.body?.title,
    status: req.body?.status,
    done: req.body?.done,
    assigneeId: req.body?.assigneeId,
  });
  if (result.kind === "invalid") return res.status(400).json({ error: result.error });
  if (result.kind === "task_missing") return res.status(404).json({ error: "Task not found" });
  if (result.kind !== "updated") return roomAccessError(res, result.kind);
  return res.json({ task: result.task });
};
