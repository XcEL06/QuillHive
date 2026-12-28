import { getClientIp } from "../../lib/clientIp";
import { appUrl as getAppUrl } from "../../lib/appUrl";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import type { Request } from "express";
import { db } from "@workspace/db";
import { blockedEmailAttemptsTable, emailVerificationTokensTable, usersTable } from "@workspace/db/schema";
import { and, eq, gt, isNull } from "drizzle-orm";

const disposableDomains = new Set([
  "10minutemail.com",
  "guerrillamail.com",
  "mailinator.com",
  "tempmail.com",
  "temp-mail.org",
  "yopmail.com",
  "trashmail.com",
  "dispostable.com",
  "fakeinbox.com",
  "throwawaymail.com",
  "getnada.com",
  "sharklasers.com",
]);

const roleBasedLocalParts = new Set([
  "admin",
  "administrator",
  "support",
  "test",
  "testing",
  "info",
  "contact",
  "sales",
  "security",
  "billing",
  "abuse",
  "noreply",
  "no-reply",
  "postmaster",
  "webmaster",
]);

const checkCache = new Map<string, { result: EmailCheckResult; expiresAt: number }>();

export type EmailCheckResult = {
  email: string;
  domain: string;
  valid: boolean;
  allowed: boolean;
  reason?: string;
  reputationScore: number;
};

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function getIpHash(req: Request): string {
  return createHash("sha256").update(getClientIp(req)).digest("hex");
}

function whitelistAllows(domain: string): boolean {
  const whitelist = process.env.EMAIL_DOMAIN_WHITELIST?.split(",").map(item => item.trim().toLowerCase()).filter(Boolean) ?? [];
  return whitelist.length > 0 && whitelist.includes(domain);
}

export function checkEmail(emailInput: string): EmailCheckResult {
  const email = normalizeEmail(emailInput);
  const cached = checkCache.get(email);
  if (cached && cached.expiresAt > Date.now()) return cached.result;
  const syntaxValid = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
  const [localPart = "", domain = ""] = email.split("@");
  let reputationScore = 100;
  let allowed = syntaxValid;
  let reason: string | undefined;
  if (!syntaxValid) {
    allowed = false;
    reason = "Invalid email format.";
    reputationScore = 0;
  } else if (!whitelistAllows(domain)) {
    if (disposableDomains.has(domain)) {
      allowed = false;
      reason = "Temporary email addresses are not allowed.";
      reputationScore = 10;
    } else if (roleBasedLocalParts.has(localPart)) {
      allowed = false;
      reason = "Role-based emails are not allowed for personal accounts.";
      reputationScore = 35;
    } else {
      if (domain.split(".").length > 3) reputationScore -= 15;
      if (domain.includes("mail") && localPart.length < 4) reputationScore -= 10;
      if (/\d{5,}/.test(localPart)) reputationScore -= 10;
      allowed = reputationScore >= 50;
      if (!allowed) reason = "Email domain reputation is too low.";
    }
  }
  const result = { email, domain, valid: syntaxValid, allowed, reason, reputationScore };
  checkCache.set(email, { result, expiresAt: Date.now() + 60 * 60_000 });
  return result;
}

export async function logBlockedEmailAttempt(email: string, result: EmailCheckResult, req: Request) {
  await db.insert(blockedEmailAttemptsTable).values({
    email: result.email || normalizeEmail(email),
    domain: result.domain || "unknown",
    reason: result.reason || "Blocked email",
    reputationScore: result.reputationScore,
    ipHash: getIpHash(req),
  });
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function getEmailPreferenceSecret(): string {
  return process.env.EMAIL_PREFERENCE_SECRET || process.env.JWT_SECRET || "quillhive-development-email-preferences";
}

export function createEmailUnsubscribeToken(userId: number): string {
  const payload = String(userId);
  const signature = createHmac("sha256", getEmailPreferenceSecret()).update(payload).digest("hex");
  return `${payload}.${signature}`;
}

export function getEmailUnsubscribeUrl(userId: number): string {
  return `${getPublicAppUrl()}/api/email/unsubscribe?token=${createEmailUnsubscribeToken(userId)}`;
}

export function verifyEmailUnsubscribeToken(token: string): number | null {
  const [payload, signature] = token.split(".");
  if (!payload || !signature || !/^\d+$/.test(payload) || !/^[a-f\d]{64}$/i.test(signature)) return null;
  const expected = createHmac("sha256", getEmailPreferenceSecret()).update(payload).digest("hex");
  if (!timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex"))) return null;
  return Number(payload) > 0 ? Number(payload) : null;
}

export async function createEmailVerification(userId: number) {
  const token = randomBytes(32).toString("hex");
  // One live verification token per account: issuing a new one
  // supersedes every earlier unused token, so old links in inboxes
  // (or leaked mail) stop working instead of accumulating.
  await db.transaction(async (tx) => {
    await tx.update(emailVerificationTokensTable)
      .set({ usedAt: new Date() })
      .where(and(
        eq(emailVerificationTokensTable.userId, userId),
        isNull(emailVerificationTokensTable.usedAt),
      ));
    await tx.insert(emailVerificationTokensTable).values({
      userId,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + 24 * 60 * 60_000),
    });
  });
  return token;
}

export async function verifyEmailToken(token: string) {
  // Atomic single-use consume (select-then-update raced).
  const [row] = await db
    .update(emailVerificationTokensTable)
    .set({ usedAt: new Date() })
    .where(and(
      eq(emailVerificationTokensTable.tokenHash, hashToken(token)),
      isNull(emailVerificationTokensTable.usedAt),
      gt(emailVerificationTokensTable.expiresAt, new Date()),
    ))
    .returning();
  if (!row) return null;
  // Never mark a deleted account verified; the token is still consumed.
  const [user] = await db
    .update(usersTable)
    .set({ emailVerified: true, updatedAt: new Date() })
    .where(and(eq(usersTable.id, row.userId), eq(usersTable.isDeleted, false)))
    .returning();
  return user ?? null;
}

export interface SendEmailOptions {
  to: string;
  subject: string;
  html?: string;
  text?: string;
  from?: string;
  replyTo?: string;
  headers?: Record<string, string>;
}

/** Derive a readable plain-text part from HTML, keeping link targets. */
export function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
      (_m, href: string, label: string) => {
        const text = label.replace(/<[^>]+>/g, "").trim();
        return text && text !== href ? `${text} (${href})` : href;
      })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function getPublicAppUrl(): string {
  return getAppUrl();
}

/**
 * Best-effort email send.
 * Priority: RESEND_API_KEY → SMTP (nodemailer) → console (dev only).
 * Missing production configuration is reported as a normal, actionable
 * result so notification/auth requests do not crash on an unrelated email
 * provider outage.
 */
export async function sendEmail(opts: SendEmailOptions): Promise<{ ok: boolean; provider: string; error?: string }> {
  // AI-network accounts use reserved @ai-agents.invalid addresses.
  // Emailing them burns provider quota and bounce reputation for mail
  // that can never arrive; skip at this single choke point so every
  // digest/nurture/notification path is covered.
  if (/@ai-agents\.invalid$/i.test(opts.to.trim()) || /\.invalid$/i.test(opts.to.trim())) {
    return { ok: true, provider: "skipped-ai-address" };
  }
  // Every HTML email ships a plain-text alternative (deliverability,
  // accessibility, text-only clients) even if a caller forgot one.
  if (opts.html && !opts.text) opts = { ...opts, text: htmlToText(opts.html) };
  const from = opts.from || process.env.EMAIL_FROM || process.env.MAIL_FROM || `no-reply@${process.env.MAIL_DOMAIN || "quillhive.app"}`;
  const resendKey = process.env.RESEND_API_KEY;
  if (resendKey) {
    try {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: opts.to, subject: opts.subject, html: opts.html, text: opts.text, headers: opts.headers, ...(opts.replyTo ? { reply_to: opts.replyTo } : {}) }),
      });
      if (!r.ok) return { ok: false, provider: "resend", error: `Resend rejected the email (HTTP ${r.status}).` };
      return { ok: true, provider: "resend" };
    } catch (error) {
      return { ok: false, provider: "resend", error: error instanceof Error ? `Resend delivery failed: ${error.message}` : "Resend delivery failed." };
    }
  }
  const smtpHost = process.env.SMTP_HOST;
  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;
  if (smtpHost && smtpUser && smtpPass) {
    try {
      const nodemailer = (await import("nodemailer")).default;
      const transporter = nodemailer.createTransport({
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
        host: smtpHost,
        port: Number(process.env.SMTP_PORT || 587),
        secure: process.env.SMTP_SECURE === "true",
        auth: { user: smtpUser, pass: smtpPass },
      });
      await transporter.sendMail({ from, to: opts.to, subject: opts.subject, html: opts.html, text: opts.text, headers: opts.headers, ...(opts.replyTo ? { replyTo: opts.replyTo } : {}) });
      return { ok: true, provider: "smtp" };
    } catch (error) {
      return { ok: false, provider: "smtp", error: error instanceof Error ? `SMTP delivery failed: ${error.message}` : "SMTP delivery failed." };
    }
  }
  return {
    ok: false,
    provider: "none",
    error: "Email delivery is not configured. Set RESEND_API_KEY or SMTP_HOST/SMTP_USER/SMTP_PASS.",
  };
}