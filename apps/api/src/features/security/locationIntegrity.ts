import { createHash } from "crypto";
import type { Request } from "express";
import { db } from "@workspace/db";
import { loginEventsTable, usersTable } from "@workspace/db/schema";
import { desc, eq } from "drizzle-orm";
import { logger } from "../../lib/logger";
import { getClientIp } from "../../lib/clientIp";

function readClientIP(req: Request): string {
  return getClientIp(req).slice(0, 128);
}

export function hashIP(req: Request): string {
  return createHash("sha256").update(readClientIP(req)).digest("hex");
}

function getHeader(req: Request, name: string): string | null {
  const value = req.headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0]?.slice(0, 128) ?? null;
  return typeof value === "string" && value.trim() ? value.slice(0, 128) : null;
}

/**
 * Normalize an edge geo country header to ISO 3166-1 alpha-2.
 * Cloudflare sends "XX" (unknown) / "T1" (Tor); anything that is not a
 * plain two-letter code becomes null so analytics never invent a country.
 */
export function normalizeCountryCode(value: string | null | undefined): string | null {
  if (!value) return null;
  const code = value.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === "XX" || code === "T1") return null;
  return code;
}

export function getLoginMeta(req: Request) {
  return {
    ipHash: hashIP(req),
    userAgent: getHeader(req, "user-agent")?.slice(0, 500),
    country: normalizeCountryCode(getHeader(req, "x-replit-user-country") ?? getHeader(req, "cf-ipcountry")),
    timezone: getHeader(req, "x-timezone") ?? (typeof req.body?.timezone === "string" ? req.body.timezone.slice(0, 128) : null),
  };
}

export function calculateLoginIntegrityRisk(input: {
  ipChanged: boolean;
  countryChanged: boolean;
  timezoneChanged: boolean;
  deviceChanged: boolean;
}): { integrityStatus: "normal" | "changed" | "review"; riskScore: number } {
  const riskScore = Math.min(100,
    (input.ipChanged ? 30 : 0)
    + (input.countryChanged ? 45 : 0)
    + (input.timezoneChanged ? 15 : 0)
    + (input.deviceChanged ? 20 : 0));
  const integrityStatus = riskScore >= 70 ? "review" : riskScore >= 20 ? "changed" : "normal";
  return { integrityStatus, riskScore };
}

export async function recordLoginIntegrity(userId: number, req: Request, options: { deferReviewBaseline?: boolean } = {}) {
  const meta = getLoginMeta(req);
  try {
    const [[user], [lastLogin]] = await Promise.all([
      db.select().from(usersTable).where(eq(usersTable.id, userId)),
      db.select({ userAgent: loginEventsTable.userAgent }).from(loginEventsTable)
        .where(eq(loginEventsTable.userId, userId))
        .orderBy(desc(loginEventsTable.createdAt))
        .limit(1),
    ]);
    const ipChanged = Boolean(user?.lastKnownIPHash && user.lastKnownIPHash !== meta.ipHash);
    const countryChanged = Boolean(user?.lastKnownCountry && meta.country && user.lastKnownCountry !== meta.country);
    const timezoneChanged = Boolean(user?.lastKnownTimezone && meta.timezone && user.lastKnownTimezone !== meta.timezone);
    const deviceChanged = Boolean(lastLogin?.userAgent && meta.userAgent && lastLogin.userAgent !== meta.userAgent);
    const { riskScore, integrityStatus } = calculateLoginIntegrityRisk({
      ipChanged,
      countryChanged,
      timezoneChanged,
      deviceChanged,
    });

    await db.insert(loginEventsTable).values({
      userId,
      ipHash: meta.ipHash,
      userAgent: meta.userAgent ?? null,
      country: meta.country,
      timezone: meta.timezone,
      integrityStatus,
      riskScore,
    });

    if (!(options.deferReviewBaseline && integrityStatus === "review")) {
      await db.update(usersTable).set({
        lastKnownIPHash: meta.ipHash,
        lastKnownCountry: meta.country ?? user?.lastKnownCountry ?? null,
        lastKnownTimezone: meta.timezone ?? user?.lastKnownTimezone ?? null,
        locationIntegrityStatus: integrityStatus,
        locationRiskScore: riskScore,
        updatedAt: new Date(),
      }).where(eq(usersTable.id, userId));
    }

    return { ...meta, integrityStatus, riskScore };
  } catch (error) {
    logger.error({ err: error, userId }, "login_integrity_check_failed");
    return { ...meta, integrityStatus: "unknown", riskScore: 0 };
  }
}

export async function acceptLoginIntegrity(userId: number, meta: {
  ipHash: string;
  country: string | null;
  timezone: string | null;
}) {
  await db.update(usersTable).set({
    lastKnownIPHash: meta.ipHash,
    lastKnownCountry: meta.country,
    lastKnownTimezone: meta.timezone,
    locationIntegrityStatus: "normal",
    locationRiskScore: 0,
    updatedAt: new Date(),
  }).where(eq(usersTable.id, userId));
}
