import { Request, Response } from "express";
import { getSessionUserId } from "../../lib/auth";
import * as CollaborationService from "./collaboration.service";
import { isValidSplit } from "../payments/money.logic";
import { db } from "@workspace/db";
import { projectDraftsTable } from "@workspace/db/schema";
import { and, desc, eq } from "drizzle-orm";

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
  const { receiverId, message } = req.body;
  if (!receiverId || !message) return res.status(400).json({ error: "receiverId and message are required" });
  if (Number(receiverId) === viewerId) return res.status(400).json({ error: "Cannot send request to yourself" });

  if (typeof message !== "string" || !message.trim() || message.trim().length > 2_000) {
    return res.status(400).json({ error: "Message must be 1 to 2,000 characters" });
  }
  try {
    const result = await CollaborationService.sendCollaborationRequest(viewerId, Number(receiverId), message);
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
  const { status } = req.body;
  if (!["accepted", "rejected"].includes(status)) {
    return res.status(400).json({ error: "status must be accepted or rejected" });
  }
  try {
    const result = await CollaborationService.updateRequestStatus(id, viewerId, status);
    if (!result) return res.status(404).json({ error: "Request not found" });
    return res.json(result);
  } catch (e: any) {
    if (e.message === "Forbidden") return res.status(403).json({ error: "Forbidden" });
    if (e.message === "RequestPending") return res.status(409).json({ error: "Accept the message request first, then retry." });
    if (e.message === "RequestResolved") return res.status(409).json({ error: "This collaboration request has already been resolved" });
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
  const result = await CollaborationService.updateRoom(viewerId, parseInt(req.params.roomId), {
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
