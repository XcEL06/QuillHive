import { Router, type Request, type Response } from "express";
import { getSessionUserId } from "../../lib/auth";
import { requireAdmin } from "../../middleware/admin";
import { preventSpam } from "../../middleware/abuseProtection";
import {
  REVIEW_TRANSACTION_TYPES,
  validateReviewInput,
  type ReviewTransactionType,
} from "./review.logic";
import * as ReviewService from "./review.service";
import { ReviewError } from "./review.service";

/**
 * Workspace ratings & reviews. No earnings gate: reviews are reputation
 * for completed work and work with creator earnings on or off.
 *  POST   /reviews                              create (completed work only)
 *  GET    /reviews/pending                      my completed work awaiting review
 *  GET    /reviews/eligibility?type=&id=        can I review this?
 *  GET    /reviews/users/:userId?page=&limit=   aggregate + paginated list
 *  GET    /reviews/aggregates?ids=1,2,3         batch aggregates (max 50)
 *  PATCH  /reviews/:id                          edit within 14 days
 *  POST   /reviews/:id/report                   report for moderation
 *  GET    /reviews/admin/reported               admin queue (reported/hidden)
 *  POST   /reviews/admin/:id/hide | /unhide     admin soft-hide / restore
 */
export const reviewsRouter = Router();

function viewerId(req: Request): number | null {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return null;
  return getSessionUserId(auth.slice(7));
}

function parseTransaction(value: unknown, idValue: unknown):
  | { type: ReviewTransactionType; id: number }
  | null {
  const id = Number(idValue);
  if (!REVIEW_TRANSACTION_TYPES.includes(value as ReviewTransactionType)) return null;
  if (!Number.isInteger(id) || id <= 0) return null;
  return { type: value as ReviewTransactionType, id };
}

function pagination(req: Request) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
  return { page, limit };
}

function handle(res: Response, e: unknown) {
  if (e instanceof ReviewError) return res.status(e.status).json({ error: e.message, code: e.code });
  throw e;
}

reviewsRouter.post("/", preventSpam("workspace-reviews", { max: 20, windowMs: 60_000 }), async (req, res) => {
  const userId = viewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const txn = parseTransaction(req.body?.transactionType, req.body?.transactionId);
  if (!txn) return res.status(400).json({ error: "transactionType and transactionId are required" });
  const input = validateReviewInput(req.body?.stars, req.body?.body);
  if (!input.ok) return res.status(400).json({ error: input.error });
  try {
    const review = await ReviewService.createReview(userId, txn.type, txn.id, input.stars, input.body);
    return res.status(201).json({ review });
  } catch (e) { return handle(res, e); }
});

reviewsRouter.get("/pending", async (req, res) => {
  const userId = viewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  return res.json({ pending: await ReviewService.listPendingReviews(userId) });
});

reviewsRouter.get("/eligibility", async (req, res) => {
  const userId = viewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const txn = parseTransaction(req.query.type, req.query.id);
  if (!txn) return res.status(400).json({ error: "type and id are required" });
  try {
    return res.json(await ReviewService.getEligibility(userId, txn.type, txn.id));
  } catch (e) { return handle(res, e); }
});

reviewsRouter.get("/aggregates", async (req, res) => {
  const raw = typeof req.query.ids === "string" ? req.query.ids : "";
  const ids = raw.split(",").map((value) => Number(value.trim()));
  if (!ids.length || ids.some((id) => !Number.isInteger(id) || id <= 0)) {
    return res.status(400).json({ error: "ids must be a comma-separated list of user ids" });
  }
  if (ids.length > ReviewService.REVIEW_AGGREGATE_BATCH_CAP) {
    return res.status(400).json({ error: `At most ${ReviewService.REVIEW_AGGREGATE_BATCH_CAP} ids per request` });
  }
  return res.json({ aggregates: await ReviewService.listReviewAggregates(ids, viewerId(req)) });
});

reviewsRouter.get("/users/:userId", async (req, res) => {
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ error: "Invalid user" });
  const { page, limit } = pagination(req);
  try {
    return res.json(await ReviewService.listUserReviews(userId, viewerId(req), page, limit));
  } catch (e) { return handle(res, e); }
});

reviewsRouter.patch("/:id", async (req, res) => {
  const userId = viewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid review" });
  const input = validateReviewInput(req.body?.stars, req.body?.body);
  if (!input.ok) return res.status(400).json({ error: input.error });
  try {
    return res.json({ review: await ReviewService.editReview(userId, id, input.stars, input.body) });
  } catch (e) { return handle(res, e); }
});

reviewsRouter.post("/:id/report", preventSpam("workspace-review-reports", { max: 20, windowMs: 60_000 }), async (req, res) => {
  const userId = viewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid review" });
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (!reason || reason.length > 1_000) {
    return res.status(400).json({ error: "A reason of 1 to 1,000 characters is required" });
  }
  const category = typeof req.body?.category === "string" && req.body.category.trim()
    ? req.body.category.trim().slice(0, 50) : "other";
  try {
    return res.json(await ReviewService.reportReview(userId, id, reason, category));
  } catch (e) { return handle(res, e); }
});

reviewsRouter.get("/admin/reported", requireAdmin, async (req, res) => {
  const { page, limit } = pagination(req);
  return res.json({ reviews: await ReviewService.listReportedReviews(page, limit), page, limit });
});

for (const action of ["hide", "unhide"] as const) {
  reviewsRouter.post(`/admin/:id/${action}`, requireAdmin, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid review" });
    const adminId = (req as any).currentUser?.id ?? viewerId(req);
    if (!adminId) return res.status(401).json({ error: "Unauthorized" });
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : undefined;
    try {
      const review = await ReviewService.setReviewHidden(adminId, id, action === "hide", reason);
      return res.json({ review });
    } catch (e) { return handle(res, e); }
  });
}
