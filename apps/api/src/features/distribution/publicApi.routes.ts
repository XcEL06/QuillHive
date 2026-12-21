import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { createHash, randomBytes } from "crypto";
import { db } from "@workspace/db";
import { apiKeysTable, postsTable, usersTable } from "@workspace/db/schema";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { requireSuperAdmin } from "../../middleware/admin";
import { publicPostCondition } from "../posts/postVisibility";

function hashKey(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

const rateBuckets = new Map<string, { count: number; reset: number }>();

interface PublicApiRequest extends Request {
  apiKey?: { id: number; userId: number; rateLimitPerMinute: number; scopes: string[] };
}

export const API_KEY_SCOPES = ["posts:read", "users:read"] as const;

export function parseApiKeyScopes(raw: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Scope gate for public-API routes. Keys created before scopes were
 * enforced have an empty scope list; those legacy keys keep read access
 * (they were issued as read keys) but any key with explicit scopes must
 * carry the route's scope (or "*").
 */
export function requireApiKeyScope(scope: (typeof API_KEY_SCOPES)[number]) {
  return (req: PublicApiRequest, res: Response, next: NextFunction): void => {
    const scopes = req.apiKey?.scopes ?? [];
    if (scopes.length === 0 || scopes.includes("*") || scopes.includes(scope)) {
      next();
      return;
    }
    res.status(403).json({ error: "insufficient_scope", requiredScope: scope });
  };
}

async function requireApiKey(req: PublicApiRequest, res: Response, next: NextFunction): Promise<void> {
  const header = req.header("Authorization") || "";
  const raw = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!raw) {
    res.status(401).json({ error: "missing_api_key" });
    return;
  }
  const [row] = await db
    .select()
    .from(apiKeysTable)
    .where(and(eq(apiKeysTable.keyHash, hashKey(raw)), eq(apiKeysTable.isActive, true), isNull(apiKeysTable.revokedAt)));
  if (!row) {
    res.status(401).json({ error: "invalid_api_key" });
    return;
  }
  const now = Date.now();
  const bucket = rateBuckets.get(String(row.id));
  if (!bucket || bucket.reset < now) {
    rateBuckets.set(String(row.id), { count: 1, reset: now + 60_000 });
  } else {
    bucket.count += 1;
    if (bucket.count > row.rateLimitPerMinute) {
      res.status(429).json({ error: "rate_limited", retryAfterSeconds: Math.ceil((bucket.reset - now) / 1000) });
      return;
    }
  }
  void db.update(apiKeysTable).set({ lastUsedAt: new Date() }).where(eq(apiKeysTable.id, row.id));
  req.apiKey = { id: row.id, userId: row.userId, rateLimitPerMinute: row.rateLimitPerMinute, scopes: parseApiKeyScopes(row.scopes) };
  next();
}

export const publicApiRouter: IRouter = Router();

publicApiRouter.get("/posts", requireApiKey, requireApiKeyScope("posts:read"), async (req: Request, res: Response) => {
  const rawLimit = Number(req.query["limit"] || 20);
  const rawOffset = Number(req.query["offset"] || 0);
  const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.floor(rawLimit))) : 20;
  const offset = Number.isFinite(rawOffset) ? Math.min(10_000, Math.max(0, Math.floor(rawOffset))) : 0;
  const rows = await db
    .select({
      id: postsTable.id,
      title: postsTable.title,
      excerpt: postsTable.excerpt,
      imageUrl: postsTable.imageUrl,
      createdAt: postsTable.createdAt,
      authorUsername: usersTable.username,
      authorDisplayName: usersTable.displayName,
    })
    .from(postsTable)
    .innerJoin(usersTable, eq(postsTable.authorId, usersTable.id))
    .where(publicPostCondition())
    .orderBy(desc(postsTable.createdAt))
    .limit(limit)
    .offset(offset);
  res.json({ data: rows, limit, offset });
});

publicApiRouter.get("/posts/:id", requireApiKey, requireApiKeyScope("posts:read"), async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }
  const [row] = await db
    .select({
      id: postsTable.id,
      title: postsTable.title,
      excerpt: postsTable.excerpt,
      content: postsTable.content,
      imageUrl: postsTable.imageUrl,
      tags: postsTable.tags,
      createdAt: postsTable.createdAt,
      authorUsername: usersTable.username,
      authorDisplayName: usersTable.displayName,
    })
    .from(postsTable)
    .innerJoin(usersTable, eq(postsTable.authorId, usersTable.id))
    .where(and(eq(postsTable.id, id), publicPostCondition()));
  if (!row) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({ data: row });
});

publicApiRouter.get("/users/:username", requireApiKey, requireApiKeyScope("users:read"), async (req: Request, res: Response) => {
  const [row] = await db
    .select({
      username: usersTable.username,
      displayName: usersTable.displayName,
      bio: usersTable.bio,
      avatarUrl: usersTable.avatarUrl,
      headline: usersTable.headline,
    })
    .from(usersTable)
    .where(and(eq(usersTable.username, req.params.username as string), eq(usersTable.isBanned, false as boolean), eq(usersTable.isDeleted, false as boolean), eq(usersTable.profileVisibility, "public")));
  if (!row) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({ data: row });
});

// Authenticated owner-side CRUD for managing API keys.
function getOwnerUserId(req: Request): number | null {
  const reqWithUser = req as Request & { currentUser?: { id?: number } };
  const v = reqWithUser.currentUser?.id;
  return typeof v === "number" ? v : null;
}

const createKeySchema = z.object({
  name: z.string().min(1).max(80),
  scopes: z.array(z.enum([...API_KEY_SCOPES, "*"])).max(4).default([]),
  rateLimitPerMinute: z.number().int().min(1).max(600).default(60),
});

export const apiKeysAdminRouter: IRouter = Router();
apiKeysAdminRouter.use(requireSuperAdmin);

apiKeysAdminRouter.get("/", async (req: Request, res: Response) => {
  const userId = getOwnerUserId(req);
  if (!userId) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const rows = await db
    .select({
      id: apiKeysTable.id,
      name: apiKeysTable.name,
      keyPrefix: apiKeysTable.keyPrefix,
      scopes: apiKeysTable.scopes,
      rateLimitPerMinute: apiKeysTable.rateLimitPerMinute,
      isActive: apiKeysTable.isActive,
      lastUsedAt: apiKeysTable.lastUsedAt,
      createdAt: apiKeysTable.createdAt,
    })
    .from(apiKeysTable)
    .where(and(eq(apiKeysTable.userId, userId), eq(apiKeysTable.isActive, true), isNull(apiKeysTable.revokedAt)))
    .orderBy(desc(apiKeysTable.createdAt));
  res.json({ data: rows });
});

apiKeysAdminRouter.post("/", async (req: Request, res: Response) => {
  const userId = getOwnerUserId(req);
  if (!userId) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const parsed = createKeySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_input", details: parsed.error.flatten() });
    return;
  }
  const raw = `qh_${randomBytes(24).toString("hex")}`;
  const [row] = await db
    .insert(apiKeysTable)
    .values({
      userId,
      name: parsed.data.name,
      keyHash: hashKey(raw),
      keyPrefix: raw.slice(0, 8),
      scopes: JSON.stringify(parsed.data.scopes),
      rateLimitPerMinute: parsed.data.rateLimitPerMinute,
    })
    .returning();
  res.status(201).json({ data: { id: row.id, name: row.name, key: raw, keyPrefix: row.keyPrefix } });
});

apiKeysAdminRouter.delete("/:id", async (req: Request, res: Response) => {
  const userId = getOwnerUserId(req);
  if (!userId) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }
  await db
    .update(apiKeysTable)
    .set({ isActive: false, revokedAt: new Date() })
    .where(and(eq(apiKeysTable.id, id), eq(apiKeysTable.userId, userId)));
  res.status(204).end();
});
