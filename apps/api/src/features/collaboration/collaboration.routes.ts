import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { eq } from "drizzle-orm";
import * as CollaborationController from "./collaboration.controller";
import { db } from "@workspace/db";
import { collaborationRoomsTable } from "@workspace/db/schema";
import { preventSpam } from "../../middleware/abuseProtection";

export const collaborationRouter = Router();
collaborationRouter.param("roomId", async (req: Request, res: Response, next: NextFunction, id: string) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return next();
  try {
    const [room] = await db.select({ id: collaborationRoomsTable.id }).from(collaborationRoomsTable).where(eq(collaborationRoomsTable.publicId, id));
    if (!room) return res.status(404).json({ error: "Workspace not found" });
    req.params.roomId = String(room.id);
    return next();
  } catch (error) {
    return next(error);
  }
});
collaborationRouter.post("/request", preventSpam("collaboration-requests", { max: 10, windowMs: 60_000 }), CollaborationController.sendRequest);
collaborationRouter.get("/requests/received", CollaborationController.getReceivedRequests);
collaborationRouter.get("/requests/sent", CollaborationController.getSentRequests);
collaborationRouter.patch("/requests/:requestId", CollaborationController.updateRequest);
collaborationRouter.get("/rooms", CollaborationController.getRooms);
collaborationRouter.post("/rooms", CollaborationController.createRoom);
collaborationRouter.get("/rooms/:roomId", CollaborationController.getRoom);
collaborationRouter.patch("/rooms/:roomId", CollaborationController.updateRoom);
collaborationRouter.get("/rooms/:roomId/members", CollaborationController.getRoomMembers);
collaborationRouter.post("/rooms/:roomId/members", preventSpam("room-members", { max: 20, windowMs: 60_000, contentField: "username" }), CollaborationController.addRoomMember);
collaborationRouter.get("/rooms/:roomId/messages", CollaborationController.getRoomMessages);
collaborationRouter.post("/rooms/:roomId/messages", preventSpam("room-messages", { max: 30, windowMs: 60_000 }), CollaborationController.postRoomMessage);
collaborationRouter.get("/rooms/:roomId/tasks", CollaborationController.getRoomTasks);
collaborationRouter.post("/rooms/:roomId/tasks", preventSpam("room-tasks", { max: 30, windowMs: 60_000 }), CollaborationController.createRoomTask);
collaborationRouter.patch("/rooms/:roomId/tasks/:taskId", CollaborationController.updateRoomTask);
collaborationRouter.post("/invite-to-job", preventSpam("job-invites", { max: 20, windowMs: 60_000 }), CollaborationController.inviteToJob);

collaborationRouter.get("/project-drafts", CollaborationController.listProjectDrafts);
collaborationRouter.post("/project-drafts", CollaborationController.createProjectDraft);
collaborationRouter.patch("/project-drafts/:draftId", CollaborationController.updateProjectDraft);
collaborationRouter.delete("/project-drafts/:draftId", CollaborationController.deleteProjectDraft);
