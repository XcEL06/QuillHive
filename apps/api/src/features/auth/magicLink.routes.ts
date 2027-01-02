import { Router, type Request, type Response } from "express";
import { createHash, randomBytes } from "crypto";
import { db } from "@workspace/db";
import { magicLinkTokensTable, usersTable } from "@workspace/db/schema";
import { and, eq, gt, isNull } from "drizzle-orm";
import { createAuthTokens } from "../../lib/auth";
import { getPublicAppUrl, sendEmail } from "../email/email.service";
import { magicLinkEmailHtml, magicLinkEmailText } from "../email/email.templates";
import { rateLimit } from "../../middleware/rateLimit";
import { getUserAccountBanStatus, temporaryRestrictionResponse } from "../../lib/accountRestriction";
import { getClientIp } from "../../lib/clientIp";
import { logger } from "../../lib/logger";
import { exposeDevTokens } from "../../lib/devTokens";
import { twoFactorChallengeBody, twoFactorRequired } from "../twofa/loginChallenge";

export const magicLinkRouter = Router();

// Rate limit magic link requests: max 5 per hour per IP to prevent spam
const magicLinkLimit = rateLimit({ windowMs: 60 * 60_000, max: 5, prefix: "magic-link-request" });
const magicLinkConsumeLimit = rateLimit({ windowMs: 15 * 60_000, max: 30, prefix: "magic-link-consume" });

const TOKEN_TTL_MS = 15 * 60 * 1000;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function ipHash(req: Request): string | null {
  return createHash("sha256").update(getClientIp(req)).digest("hex");
}

magicLinkRouter.post("/request", magicLinkLimit, async (req, res: Response) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  if (!email || !email.includes("@")) {
    return res.status(400).json({ error: "Valid email required" });
  }

  const [user] = await db.select({ id: usersTable.id, email: usersTable.email })
    .from(usersTable)
    .where(eq(usersTable.email, email))
    .limit(1);

  if (user) {
    const token = randomBytes(32).toString("base64url");
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS);
    await db.insert(magicLinkTokensTable).values({
      email,
      tokenHash,
      expiresAt,
      ipHash: ipHash(req),
      userAgent: (req.headers["user-agent"] || "").slice(0, 200),
    });

    const url = `${getPublicAppUrl()}/auth/magic?token=${token}`;
    const brand = process.env.BRAND_NAME || "QuillHive";

    const result = await sendEmail({
      to: email,
      subject: `Your ${brand} sign-in link`,
      html: magicLinkEmailHtml({ link: url }),
      text: magicLinkEmailText({ link: url }),
    });
    if (!result.ok) {
      // Never surface delivery failure to the caller: a 503 only for
      // existing accounts is an account-enumeration oracle.
      logger.warn({ reason: result.error }, "magic_link_email_unavailable");
    }

    if (exposeDevTokens()) {
      // Development only (exact NODE_ENV match). The link itself is
      // never logged: logs outlive the request and are widely copied.
      return res.json({ ok: true, devLink: url });
    }
  }

  return res.json({ ok: true });
});

magicLinkRouter.post("/consume", magicLinkConsumeLimit, async (req, res: Response) => {
  const token = String(req.body?.token ?? "").trim();
  if (!token) return res.status(400).json({ error: "Token required" });
  const tokenHash = hashToken(token);

  // Atomic single-use consume: the UPDATE only matches an unused,
  // unexpired row, so two concurrent requests with the same token
  // cannot both succeed (previously select-then-update raced).
  const [row] = await db.update(magicLinkTokensTable)
    .set({ usedAt: new Date() })
    .where(and(
      eq(magicLinkTokensTable.tokenHash, tokenHash),
      isNull(magicLinkTokensTable.usedAt),
      gt(magicLinkTokensTable.expiresAt, new Date()),
    ))
    .returning();

  if (!row) return res.status(400).json({ error: "Invalid or expired link" });

  const [user] = await db.select().from(usersTable).where(eq(usersTable.email, row.email)).limit(1);
  if (!user || user.isDeleted) return res.status(400).json({ error: "Invalid or expired link" });
  if (!user.emailVerified) return res.status(403).json({ error: "Please verify your email before using a magic link." });
  const banStatus = await getUserAccountBanStatus(user.id);
  if (banStatus?.kind === "temporary") return res.status(403).json(temporaryRestrictionResponse(banStatus.until, banStatus.reason));
  if (banStatus?.kind === "permanent") return res.status(403).json({ error: "Account banned", reason: banStatus.reason });

  if (twoFactorRequired(user)) {
    return res.status(202).json(twoFactorChallengeBody(user));
  }

  const ua = (req.headers["user-agent"] || "").slice(0, 200);
  const tokens = await createAuthTokens(user.id, { userAgent: ua, ipHash: ipHash(req) ?? undefined });

  const { getUserWithCounts } = await import("../profiles/profile.service");
  const safeUser = await getUserWithCounts(user.id, user.id);
  return res.json({ user: safeUser, ...tokens });
});
