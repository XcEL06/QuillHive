import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { requireAuth } from "../../middleware/admin";
import { validateBody } from "../../middleware/validate";
import { rateLimit } from "../../middleware/rateLimit";
import { generateTotpSecret, otpauthUrl, verifyTotp } from "./totp";

export const twofaRouter = Router();

const strictLimit = rateLimit({ windowMs: 60_000, max: 10 });


twofaRouter.post("/setup", requireAuth, strictLimit, async (req: any, res) => {
  const [existing] = await db.select({ twoFactorEnabled: usersTable.twoFactorEnabled }).from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  if (existing?.twoFactorEnabled) {
    return res.status(400).json({ error: "2FA is already enabled. Disable it before setting up a new secret." });
  }
  const secret = generateTotpSecret();
  await db.update(usersTable).set({ twoFactorSecret: secret }).where(eq(usersTable.id, req.currentUser.id));
  const account = req.currentUser.email || req.currentUser.username || `user-${req.currentUser.id}`;
  return res.json({
    secret,
    otpauthUrl: otpauthUrl(secret, account),
    message: "Add this secret to your authenticator app, then call /2fa/enable with a valid token to activate.",
  });
});

twofaRouter.post("/enable", requireAuth, strictLimit, validateBody(z.object({ token: z.string().length(6) })), async (req: any, res) => {
  const [user] = await db.select({ twoFactorSecret: usersTable.twoFactorSecret }).from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  if (!user?.twoFactorSecret) return res.status(400).json({ error: "Run /2fa/setup first" });
  if (!verifyTotp(user.twoFactorSecret, req.body.token)) return res.status(400).json({ error: "Invalid token" });
  await db.update(usersTable).set({ twoFactorEnabled: true, updatedAt: new Date() }).where(eq(usersTable.id, req.currentUser.id));
  return res.json({ ok: true, message: "Two-factor authentication enabled" });
});

twofaRouter.post("/disable", requireAuth, strictLimit, validateBody(z.object({ token: z.string().length(6) })), async (req: any, res) => {
  const [user] = await db.select({ twoFactorSecret: usersTable.twoFactorSecret, twoFactorEnabled: usersTable.twoFactorEnabled }).from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  if (!user?.twoFactorEnabled) return res.status(400).json({ error: "2FA is not enabled" });
  if (!verifyTotp(user.twoFactorSecret!, req.body.token)) return res.status(400).json({ error: "Invalid token" });
  await db.update(usersTable).set({ twoFactorEnabled: false, twoFactorSecret: null, updatedAt: new Date() }).where(eq(usersTable.id, req.currentUser.id));
  return res.json({ ok: true, message: "Two-factor authentication disabled" });
});

twofaRouter.post("/verify", requireAuth, strictLimit, validateBody(z.object({ token: z.string().length(6) })), async (req: any, res) => {
  const [user] = await db.select({ twoFactorSecret: usersTable.twoFactorSecret, twoFactorEnabled: usersTable.twoFactorEnabled }).from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  if (!user?.twoFactorEnabled) return res.status(400).json({ error: "2FA not enabled" });
  const valid = verifyTotp(user.twoFactorSecret!, req.body.token);
  return res.json({ valid });
});

twofaRouter.get("/status", requireAuth, async (req: any, res) => {
  const [user] = await db.select({ twoFactorEnabled: usersTable.twoFactorEnabled }).from(usersTable).where(eq(usersTable.id, req.currentUser.id));
  return res.json({ enabled: user?.twoFactorEnabled ?? false });
});
