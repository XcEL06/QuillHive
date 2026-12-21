import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { requireAuth } from "../../middleware/admin";
import { DEFAULT_NOTIFICATION_PREFS, mergeNotificationPrefs } from "./notificationPrefs";

interface AuthedReq extends Request {
  currentUser: { id: number };
}

export const notificationPrefsRouter = Router();

const channelSchema = z.object({
  inApp: z.boolean(),
  push: z.boolean(),
  email: z.boolean(),
});

const updatePrefsSchema = z.record(z.string(), channelSchema);

function isMissingPrefsColumn(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const databaseError = error as { code?: unknown; message?: unknown };
  return databaseError.code === "42703"
    && typeof databaseError.message === "string"
    && databaseError.message.includes("notification_prefs");
}

const DEFAULT_PREFS = DEFAULT_NOTIFICATION_PREFS;

notificationPrefsRouter.get("/preferences", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  const userId = (req as AuthedReq).currentUser.id;
  try {
    const [user] = await db
      .select({ notificationPrefs: usersTable.notificationPrefs })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);
    return res.json({ preferences: mergeNotificationPrefs(user?.notificationPrefs) });
  } catch (error) {
    if (isMissingPrefsColumn(error)) return res.json({ preferences: DEFAULT_PREFS });
    return next(error);
  }
});

notificationPrefsRouter.patch("/preferences", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  const userId = (req as AuthedReq).currentUser.id;
  const parsed = updatePrefsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_prefs", issues: parsed.error.issues });

  try {
    const [user] = await db
      .select({ notificationPrefs: usersTable.notificationPrefs })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);
    const existing = (user?.notificationPrefs ?? {}) as Record<string, { inApp: boolean; push: boolean; email: boolean }>;
    // Only persist known notification types; unknown keys would otherwise
    // accumulate in the JSON column and never take effect.
    const knownUpdates = Object.fromEntries(
      Object.entries(parsed.data).filter(([type]) => type in DEFAULT_PREFS),
    );
    const updated = { ...existing, ...knownUpdates };

    await db.update(usersTable).set({ notificationPrefs: updated, updatedAt: new Date() }).where(eq(usersTable.id, userId));
    return res.json({ ok: true, preferences: mergeNotificationPrefs(updated), prefs: updated });
  } catch (error) {
    if (isMissingPrefsColumn(error)) {
      return res.status(503).json({
        error: "notification_preferences_unavailable",
        message: "Notification preferences cannot be saved until the database schema is updated.",
      });
    }
    return next(error);
  }
});

notificationPrefsRouter.post("/preferences/reset", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  const userId = (req as AuthedReq).currentUser.id;
  try {
    await db.update(usersTable).set({ notificationPrefs: DEFAULT_PREFS }).where(eq(usersTable.id, userId));
    return res.json({ ok: true, prefs: DEFAULT_PREFS });
  } catch (error) {
    if (isMissingPrefsColumn(error)) {
      return res.status(503).json({
        error: "notification_preferences_unavailable",
        message: "Notification preferences cannot be saved until the database schema is updated.",
      });
    }
    return next(error);
  }
});

export { DEFAULT_PREFS };
