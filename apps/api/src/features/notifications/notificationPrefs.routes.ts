import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { requireAuth } from "../../middleware/admin";
import {
  DEFAULT_NOTIFICATION_PREFS,
  NOTIFICATION_REGISTRY,
  canonicalNotificationType,
  isValidQuietTime,
  mergeNotificationPrefs,
} from "./notificationPrefs";

interface AuthedReq extends Request {
  currentUser: { id: number };
}

export const notificationPrefsRouter = Router();

// Partial on purpose: toggling one channel must not require (or reset)
// the others. Missing channels keep their saved/default values below.
const channelSchema = z.object({
  inApp: z.boolean().optional(),
  push: z.boolean().optional(),
  email: z.boolean().optional(),
}).refine(
  (value) => value.inApp !== undefined || value.push !== undefined || value.email !== undefined,
  { message: "At least one channel preference is required" },
);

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
      .select({
        notificationPrefs: usersTable.notificationPrefs,
        quietHoursEnabled: usersTable.quietHoursEnabled,
        quietHoursStart: usersTable.quietHoursStart,
        quietHoursEnd: usersTable.quietHoursEnd,
        quietHoursTimezone: usersTable.quietHoursTimezone,
      })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);
    return res.json({
      preferences: mergeNotificationPrefs(user?.notificationPrefs),
      // The registry is the Settings UI's row list: labels, groups and
      // channel honesty come from the same source the service enforces.
      registry: NOTIFICATION_REGISTRY,
      quietHours: {
        enabled: user?.quietHoursEnabled ?? false,
        start: user?.quietHoursStart ?? "22:00",
        end: user?.quietHoursEnd ?? "07:00",
        timezone: user?.quietHoursTimezone ?? null,
      },
    });
  } catch (error) {
    if (isMissingPrefsColumn(error)) {
      // Do not mask a missing column with defaults: Settings would show
      // choices that can never persist. Surface it so it gets fixed.
      return res.status(503).json({
        error: "notification_preferences_unavailable",
        message: "Notification preferences cannot be loaded until the database schema is updated.",
      });
    }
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
    const existing = (user?.notificationPrefs ?? {}) as Record<string, Partial<{ inApp: boolean; push: boolean; email: boolean }>>;
    // Only persist known notification types; unknown keys would otherwise
    // accumulate in the JSON column and never take effect. Merge per
    // channel so a partial update preserves the other channels' choices
    // (including saved `false` values).
    const updated: Record<string, { inApp: boolean; push: boolean; email: boolean }> = {};
    for (const [type, channels] of Object.entries(existing)) {
      const canonical = canonicalNotificationType(type);
      if (canonical in DEFAULT_PREFS && !(canonical in updated)) {
        updated[canonical] = { ...DEFAULT_PREFS[canonical], ...channels };
      }
    }
    for (const [type, channels] of Object.entries(parsed.data)) {
      const canonical = canonicalNotificationType(type);
      if (!(canonical in DEFAULT_PREFS)) continue;
      updated[canonical] = { ...(updated[canonical] ?? DEFAULT_PREFS[canonical]), ...channels };
    }

    const written = await db
      .update(usersTable)
      .set({ notificationPrefs: updated, updatedAt: new Date() })
      .where(eq(usersTable.id, userId))
      .returning({ notificationPrefs: usersTable.notificationPrefs });
    if (!written[0]) {
      return res.status(404).json({ error: "user_not_found", message: "Your account could not be found." });
    }
    // Respond with what is actually stored, read back from the write, so
    // the client resyncs to persisted truth rather than its own payload.
    const persisted = written[0].notificationPrefs;
    return res.json({ ok: true, preferences: mergeNotificationPrefs(persisted), prefs: persisted });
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
    return res.json({ ok: true, preferences: mergeNotificationPrefs(DEFAULT_PREFS), prefs: DEFAULT_PREFS });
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

const quietHoursSchema = z.object({
  enabled: z.boolean(),
  start: z.string().refine(isValidQuietTime, { message: "start must be HH:MM" }),
  end: z.string().refine(isValidQuietTime, { message: "end must be HH:MM" }),
  timezone: z.string().max(64).nullable().optional(),
});

notificationPrefsRouter.patch("/quiet-hours", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  const userId = (req as AuthedReq).currentUser.id;
  const parsed = quietHoursSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_quiet_hours", issues: parsed.error.issues });
  const { enabled, start, end } = parsed.data;
  let timezone = parsed.data.timezone ?? null;
  if (timezone) {
    try {
      // Throws RangeError for a non-IANA zone; storing it would silently
      // fall back to UTC at delivery time.
      new Intl.DateTimeFormat("en-GB", { timeZone: timezone });
    } catch {
      return res.status(400).json({ error: "invalid_timezone", message: "timezone must be an IANA timezone name" });
    }
  }
  try {
    const written = await db
      .update(usersTable)
      .set({
        quietHoursEnabled: enabled,
        quietHoursStart: start,
        quietHoursEnd: end,
        quietHoursTimezone: timezone,
        updatedAt: new Date(),
      })
      .where(eq(usersTable.id, userId))
      .returning({
        quietHoursEnabled: usersTable.quietHoursEnabled,
        quietHoursStart: usersTable.quietHoursStart,
        quietHoursEnd: usersTable.quietHoursEnd,
        quietHoursTimezone: usersTable.quietHoursTimezone,
      });
    if (!written[0]) return res.status(404).json({ error: "user_not_found", message: "Your account could not be found." });
    const row = written[0];
    return res.json({
      ok: true,
      quietHours: {
        enabled: row.quietHoursEnabled,
        start: row.quietHoursStart,
        end: row.quietHoursEnd,
        timezone: row.quietHoursTimezone,
      },
    });
  } catch (error) {
    return next(error);
  }
});

export { DEFAULT_PREFS };
