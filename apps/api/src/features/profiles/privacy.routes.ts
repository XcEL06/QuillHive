import { Router, type Response } from "express";
import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { getViewerId } from "../../lib/auth-types";
import { deleteCachePattern } from "../../lib/cache";
import { memDeletePattern } from "../../lib/memCache";
import { invalidateUserCache } from "./profile.service";
import {
  isTrustDisplayMode,
  isTrustVisibility,
} from "../trust/trustVisibilityPolicy";

export const privacyRouter = Router();

const ALLOWED_VISIBILITY = new Set(["public", "private", "followers"]);

const privacySelection = {
  profileVisibility: usersTable.profileVisibility,
  trustScoreVisibility: usersTable.trustScoreVisibility,
  trustScoreDisplay: usersTable.trustScoreDisplay,
  showEmail: usersTable.showEmail,
  showWebsite: usersTable.showWebsite,
  showLocation: usersTable.showLocation,
  showPostsToEveryone: usersTable.showPostsToEveryone,
  allowMessagesFromAnyone: usersTable.allowMessagesFromAnyone,
  showInSearch: usersTable.showInSearch,
};

privacyRouter.get("/", async (req, res: Response) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const [u] = await db.select(privacySelection).from(usersTable).where(eq(usersTable.id, userId));
  if (!u) return res.status(404).json({ error: "User not found" });
  return res.json(u);
});

privacyRouter.patch("/", async (req, res: Response) => {
  const userId = getViewerId(req);
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const body = req.body ?? {};
  const updates: Record<string, unknown> = { updatedAt: new Date() };

  if (body.profileVisibility !== undefined) {
    if (typeof body.profileVisibility !== "string" || !ALLOWED_VISIBILITY.has(body.profileVisibility)) {
      return res.status(400).json({ error: "profileVisibility must be public, followers, or private" });
    }
    updates.profileVisibility = body.profileVisibility;
  }
  if (body.trustScoreVisibility !== undefined) {
    if (!isTrustVisibility(body.trustScoreVisibility)) {
      return res.status(400).json({ error: "trustScoreVisibility must be public, followers, mutuals, or private" });
    }
    updates.trustScoreVisibility = body.trustScoreVisibility;
  }
  if (body.trustScoreDisplay !== undefined) {
    if (!isTrustDisplayMode(body.trustScoreDisplay)) {
      return res.status(400).json({ error: "trustScoreDisplay must be score_level, level_only, or hidden" });
    }
    updates.trustScoreDisplay = body.trustScoreDisplay;
  }
  for (const k of ["showEmail", "showWebsite", "showLocation", "showPostsToEveryone", "allowMessagesFromAnyone", "showInSearch"] as const) {
    if (typeof body[k] === "boolean") updates[k] = body[k];
  }
  if (Object.keys(updates).length === 1) {
    return res.status(400).json({ error: "No valid fields to update" });
  }
  // Partial update: only the fields sent are written, and the response is
  // the verified row read back from the database (RETURNING), so a save
  // can never silently wipe or misreport the other settings.
  const [updated] = await db.update(usersTable).set(updates).where(eq(usersTable.id, userId)).returning(privacySelection);
  if (!updated) return res.status(404).json({ error: "User not found" });
  await invalidateUserCache(userId);
  if (
    updates.profileVisibility !== undefined ||
    updates.showPostsToEveryone !== undefined ||
    updates.trustScoreVisibility !== undefined ||
    updates.trustScoreDisplay !== undefined
  ) {
    // Anonymous feed/trending payloads embed author trust badges; a
    // visibility change must not keep serving the old disclosure.
    await deleteCachePattern("feed:*");
    await deleteCachePattern("trending:*");
    memDeletePattern("trending:");
  }
  return res.json(updated);
});
