import type { RequestHandler } from "express";
import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { isFeatureEnabled, type FeatureFlagKey } from "../lib/featureFlags";
import { getSessionUserId } from "../lib/auth";
import { logger } from "../lib/logger";

/**
 * Shared server-side feature-flag gate. Apply to every route group whose
 * feature can be toggled off, e.g.
 *   router.use("/ads", requireFeatureFlag("ads_enabled"), adsRouter)
 * (ads/boost/payment routes: apply in their routers, taking care not to
 * gate payment webhooks for already-paid campaigns.)
 */
export function requireFeatureFlag(key: FeatureFlagKey): RequestHandler {
  return async (_req, res, next) => {
    try {
      if (!(await isFeatureEnabled(key))) {
        return res.status(403).json({ error: "feature_disabled", feature: key, message: "This feature is currently disabled." });
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}

// Paths that stay writable during maintenance: signing in/out and token
// refresh (so admins can get in and sessions do not rot), plus the
// health probe. Everything else mutating returns 503 for non-admins.
const MAINTENANCE_EXEMPT_PREFIXES = [
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/refresh",
  "/api/auth/2fa/login-verify",
  // Login equivalents: an admin must still be able to sign in (and turn
  // maintenance off) via magic link, passkey, or OAuth during maintenance.
  // The web app still blocks non-admins while maintenance is on.
  "/api/auth/magic-link/consume",
  "/api/auth/passkey/authenticate",
  "/api/auth/oauth",
  "/api/healthz",
];

/**
 * maintenance_mode enforcement. Previously the flag only hid UI in the
 * web app; the API kept accepting writes. Reads stay available, writes
 * are rejected with 503 { error: "maintenance_mode" } except for
 * admin/super_admin accounts (so the owner can still operate/fix).
 */
export const maintenanceModeGate: RequestHandler = async (req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const path = (req.originalUrl ?? req.url).split("?")[0] ?? "";
  if (MAINTENANCE_EXEMPT_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
    return next();
  }
  // Payment/provider webhooks are not user writes; dropping them during
  // maintenance would lose payment events for already-paid campaigns.
  if (path.includes("/webhook")) return next();
  try {
    if (!(await isFeatureEnabled("maintenance_mode"))) return next();
  } catch (err) {
    // A flag-store outage must not take writes down with it; the flag
    // defaults to off when unset.
    logger.warn({ err }, "maintenance_mode_check_failed");
    return next();
  }

  const auth = req.headers.authorization;
  const userId = auth?.startsWith("Bearer ") ? getSessionUserId(auth.slice(7)) : null;
  if (userId) {
    try {
      const [user] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, userId));
      if (user?.role === "admin" || user?.role === "super_admin") return next();
    } catch (err) {
      logger.warn({ err }, "maintenance_mode_admin_check_failed");
    }
  }
  return res.status(503).json({
    error: "maintenance_mode",
    message: "QuillHive is temporarily in maintenance mode. Please try again shortly.",
  });
};
