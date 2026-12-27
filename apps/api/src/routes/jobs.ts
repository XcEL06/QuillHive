import { Router } from "express";
import { db } from "@workspace/db";
import {
  jobsTable, usersTable, topicFollowsTable, topicsTable,
  creatorProfilesTable, creatorAvailabilityTable, userTrustScoresTable, postsTable,
  opportunityApplicationsTable, conversationsTable, collaborationRoomsTable,
} from "@workspace/db/schema";
import { eq, desc, and, or, isNull, gt, sql, inArray, notInArray, gte, ilike, lte, count, ne } from "drizzle-orm";
import { z } from "zod";
import { getSessionUserId } from "../lib/auth";
import { getUserWithCounts } from "../features/profiles/profile.service";
import { resolveTrustBadge, resolveTrustBadges } from "../features/trust/trustVisibility";
import { notify } from "../features/notifications/notification.service";
import {
  DEFAULT_OPPORTUNITY_LIFETIME_MS,
  decideOpportunityApplication,
  getOpportunityExpiry,
  isOpportunityExpired,
  resolveCompletionAction,
} from "../features/creator-economy/opportunityWorkflow";
import { canReapply, isPublicJob } from "../features/payments/money.logic";
import { getMutualBlockSet, isBlockedBetween } from "../features/safety/blocks.service";
import { isFeatureEnabled } from "../lib/featureFlags";
import { sendMessage, startConversation } from "../features/messaging/messaging.service";
import { preventSpam } from "../middleware/abuseProtection";

/** Display compensation derived from structured budget fields. */
export function compensationDisplay(job: {
  compensation?: string | null;
  budgetMin?: number | null;
  budgetMax?: number | null;
  budgetCurrency?: string | null;
  budgetPeriod?: string | null;
  budget?: number | null;
}): string | null {
  const min = job.budgetMin ?? job.budget ?? null;
  if (min == null) return job.compensation ?? null;
  const currency = (job.budgetCurrency ?? "USD").toUpperCase();
  const range = job.budgetMax != null && job.budgetMax !== min ? `${min}–${job.budgetMax}` : `${min}`;
  return `${currency} ${range}${job.budgetPeriod === "hourly" ? "/hr" : " fixed"}`;
}

const SCAM_PATTERNS = [
  /registration\s*fee/i,
  /pay\s*(a\s*)?(small\s*)?(deposit|fee)\s*to\s*(apply|start|begin)/i,
  /processing\s*fee/i,
  /training\s*fee/i,
  /send.*(money|payment|deposit).*before/i,
  /application\s*fee/i,
  /activation\s*fee/i,
];

function normalizeSkills(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((skill): skill is string => typeof skill === "string" && skill.trim().length > 0);
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? normalizeSkills(parsed) : [];
  } catch {
    return value.trim() ? [value.trim()] : [];
  }
}

/** Escape LIKE/ILIKE wildcards so user search text matches literally. */
export function escapeLike(value: string): string {
  return value.replace(/[%_\\]/g, "\\$&");
}
export function likePattern(value: string): string {
  return `%${escapeLike(value)}%`;
}

// ── Match scoring ──────────────────────────────────────────────────────────────
const IDENTITY_KEYWORDS: Record<string, string[]> = {
  writer:       ["writing", "content", "copy", "blog", "article", "fiction", "editorial", "poet", "author", "script"],
  artist:       ["design", "illustration", "art", "visual", "graphic", "creative", "motion", "animation"],
  builder:      ["developer", "engineer", "technical", "code", "software", "web", "app"],
  professional: ["consulting", "business", "marketing", "strategy", "brand", "pr", "comms"],
  student:      ["research", "academic", "education", "intern", "entry-level"],
  community:    ["community", "social", "engagement", "moderator", "growth"],
  creator: ["content", "creator", "media", "video", "design"],
  hobbyist: ["hobby", "craft", "community", "creative"],
  other: [],
};

function scoreJobForCreator(
  job: { skills: string; category: string | null; title: string; description: string },
  userSkills: string[],
  userTopicNames: string[],
  identityType: string | null,
  trustUti: number,
  trustTier: string,
  recentPosts: number,
): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];
  const jobSkillsArr = normalizeSkills(job.skills);
  const jobText = `${job.title} ${job.description} ${job.category ?? ""} ${jobSkillsArr.join(" ")}`.toLowerCase();

  // 1. Skill overlap (max 40 pts)
  const matchedSkills = userSkills
    .map(s => s.toLowerCase())
    .filter(s => jobSkillsArr.some(js => js.toLowerCase().includes(s) || s.includes(js.toLowerCase())) || jobText.includes(s));
  if (matchedSkills.length > 0) {
    score += Math.min(40, matchedSkills.length * 14);
    reasons.push(`Skills match: ${matchedSkills.slice(0, 2).join(", ")}`);
  }

  // 2. Topic/interest overlap (max 25 pts)
  const matchedTopics = userTopicNames.map(t => t.toLowerCase()).filter(t => jobText.includes(t));
  if (matchedTopics.length > 0) {
    score += Math.min(25, matchedTopics.length * 12);
    reasons.push(`Matches your ${matchedTopics[0]} interest`);
  }

  // 3. Identity alignment (max 20 pts)
  const aligned = (IDENTITY_KEYWORDS[identityType ?? ""] ?? []).filter(kw => jobText.includes(kw));
  if (aligned.length > 0) {
    score += 20;
    reasons.push("Matches your creator type");
  }

  // 4. Trust quality signal (max 10 pts)
  const trustBonus = trustTier === "trusted" ? 10 : trustUti > 70 ? 7 : trustUti > 50 ? 4 : 0;
  if (trustBonus > 0) {
    score += trustBonus;
    if (trustTier === "trusted") reasons.push("Your trust score qualifies you");
  }

  // 5. Activity bonus (max 5 pts)
  if (recentPosts > 0) {
    score += Math.min(5, recentPosts);
    reasons.push("Active creator");
  }

  return { score: Math.min(100, Math.round(score)), reasons };
}

function scoreCreatorForJob(
  jobSkillsArr: string[],
  jobText: string,
  creatorSkills: string[],
  topicNames: string[],
  identityType: string | null,
  trustUti: number,
  trustTier: string,
  recentPosts: number,
): { score: number; reasons: string[] } {
  return scoreJobForCreator(
    { skills: JSON.stringify(jobSkillsArr), category: null, title: jobText.slice(0, 80), description: jobText },
    creatorSkills, topicNames, identityType, trustUti, trustTier, recentPosts,
  );
}

const router = Router();

function getViewerId(req: any): number | null {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return null;
  return getSessionUserId(auth.slice(7));
}

async function enrichJob(job: any, viewerId: number | null) {
  const author = await getUserWithCounts(job.authorId, viewerId);
  // Author trust disclosure follows the author's visibility/display
  // settings; hidden means null fields, not a fabricated default score.
  const trustBadge = await resolveTrustBadge(viewerId, job.authorId);
  const joinedAt = author?.createdAt ? new Date(author.createdAt).getTime() : 0;
  const isNewAccount = trustBadge?.uti != null && joinedAt > 0 && Date.now() - joinedAt < 14 * 24 * 60 * 60 * 1000 && trustBadge.uti <= 50;
  const effectiveExpiry = getOpportunityExpiry(job.expiresAt, new Date(job.createdAt));
  return {
    ...job,
    compensation: compensationDisplay(job),
    expiresAt: effectiveExpiry,
    isActive: Boolean(job.isActive) && !isOpportunityExpired(job.expiresAt, new Date(job.createdAt)),
    skills: normalizeSkills(job.skills),
    author: author ? {
      id: author.id,
      username: author.username,
      displayName: author.displayName,
      avatarUrl: author.avatarUrl,
      createdAt: author.createdAt,
      headline: author.headline,
      trustTier: isNewAccount ? "new" : trustBadge?.tier ?? null,
      trustScore: trustBadge?.uti ?? null,
      creatorLevel: trustBadge?.creatorLevel ?? null,
      trustBadge,
    } : null,
  };
}

router.get("/", async (req, res) => {
  const viewerId = getViewerId(req);
  const type = req.query.type as string | undefined;
  const category = req.query.category as string | undefined;
  const q = (req.query.q as string | undefined)?.trim();
  const remoteParam = req.query.remote as string | undefined;
  const budgetMaxParam = Number(req.query.budgetMax);
  const budgetCurrency = ((req.query.budgetCurrency as string | undefined) ?? "USD").toUpperCase();
  const page = Math.max(1, parseInt(req.query.page as string) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit as string) || 20));
  const now = new Date();
  // scope=mine is the owner's management list (closed / under-review /
  // expired included). The default list is public-only for everyone,
  // including the owner, so total/page counts match what is rendered —
  // previously own closed rows inflated counts and produced short pages
  // the client then hid.
  const scopeMine = req.query.scope === "mine";
  if (scopeMine && !viewerId) return res.status(401).json({ error: "Unauthorized" });

  const publicListing = and(
    eq(jobsTable.isActive, true),
    eq(jobsTable.isApproved, true),
    eq(jobsTable.moderationStatus, "published"),
    or(
      gt(jobsTable.expiresAt, now),
      and(isNull(jobsTable.expiresAt), gt(jobsTable.createdAt, new Date(now.getTime() - DEFAULT_OPPORTUNITY_LIFETIME_MS))),
    ),
  );
  const conds: any[] = scopeMine
    ? [eq(jobsTable.authorId, viewerId!)]
    : [
        publicListing!,
        // A public listing from a banned/deleted/private author is not public.
        eq(usersTable.isBanned, false),
        eq(usersTable.isDeleted, false),
        eq(usersTable.profileVisibility, "public"),
      ];
  if (!scopeMine && viewerId) {
    const blocked = [...await getMutualBlockSet(viewerId)];
    if (blocked.length) conds.push(notInArray(jobsTable.authorId, blocked));
  }
  if (type) conds.push(eq(jobsTable.type, type));
  if (category) conds.push(eq(jobsTable.category, category));
  if (remoteParam === "true") conds.push(eq(jobsTable.remote, true));
  if (remoteParam === "false") conds.push(eq(jobsTable.remote, false));
  if (q) {
    const pattern = likePattern(q);
    conds.push(or(
      ilike(jobsTable.title, pattern),
      ilike(jobsTable.description, pattern),
      ilike(jobsTable.category, pattern),
      ilike(jobsTable.skills, pattern),
      ilike(jobsTable.companyName, pattern),
      ilike(jobsTable.location, pattern),
    ));
  }
  if (Number.isFinite(budgetMaxParam) && budgetMaxParam > 0) {
    // Budget filter compares structured fields in one currency only.
    conds.push(and(
      sql`upper(coalesce(${jobsTable.budgetCurrency}, 'USD')) = ${budgetCurrency}`,
      or(lte(jobsTable.budgetMin, budgetMaxParam), lte(jobsTable.budget, budgetMaxParam)),
    ));
  }

  const base = () => db.select({ job: jobsTable }).from(jobsTable)
    .innerJoin(usersTable, eq(usersTable.id, jobsTable.authorId))
    .where(and(...conds));
  const [rows, totalRows] = await Promise.all([
    base()
      .orderBy(
        sql`(case when ${jobsTable.isFeatured} = true and (${jobsTable.featuredUntil} is null or ${jobsTable.featuredUntil} > now()) then 0 else 1 end)`,
        desc(jobsTable.createdAt),
        desc(jobsTable.id),
      )
      .limit(limit)
      .offset((page - 1) * limit),
    db.select({ total: count() }).from(jobsTable)
      .innerJoin(usersTable, eq(usersTable.id, jobsTable.authorId))
      .where(and(...conds)),
  ]);
  const jobs = rows.map(r => r.job);

  const enriched = await Promise.all(jobs.map(async (j) => {
    const full = await enrichJob(j, viewerId);
    // Contact/fee details are not list data for other people's listings.
    if (j.authorId !== viewerId) return { ...full, applyEmail: null, feeDetails: null };
    return full;
  }));
  const total = totalRows[0]?.total ?? 0;
  return res.json({ jobs: enriched, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
});

const jobInputSchema = z.object({
  title: z.string().trim().min(1).max(180),
  description: z.string().trim().min(1).max(50_000),
  type: z.string().trim().min(1).max(50),
  skills: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  compensation: z.string().max(200).nullable().optional(),
  feeDetails: z.string().trim().max(2_000).nullable().optional(),
  expiresAt: z.string().datetime().optional(),
  remote: z.boolean().optional(),
  location: z.string().max(200).nullable().optional(),
  isPaid: z.boolean().optional(),
  budget: z.number().finite().nonnegative().max(10_000_000).nullable().optional(),
  budgetMin: z.number().finite().nonnegative().max(10_000_000).nullable().optional(),
  budgetMax: z.number().finite().nonnegative().max(10_000_000).nullable().optional(),
  budgetCurrency: z.string().regex(/^[A-Za-z]{3}$/, "Currency must be a 3-letter code").nullable().optional(),
  budgetPeriod: z.enum(["fixed", "hourly"]).nullable().optional(),
  companyName: z.string().max(200).nullable().optional(),
  applyUrl: z.string().url().refine(u => /^https?:\/\//i.test(u), "Apply URL must start with http:// or https://").nullable().optional(),
  applyEmail: z.string().email().nullable().optional(),
  category: z.string().max(80).nullable().optional(),
  isActive: z.boolean().optional(),
}).strict();

const createJobSchema = jobInputSchema.extend({
  title: z.string().trim().min(1).max(180),
  description: z.string().trim().min(1).max(50_000),
  type: z.string().trim().min(1).max(50),
});

router.post("/", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });

  const parsed = createJobSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid opportunity" });
  const data = parsed.data;
  const { title, description, type, skills, compensation, remote, location,
    feeDetails, expiresAt: requestedExpiry, isPaid, budget, budgetMin, budgetMax,
    budgetCurrency, budgetPeriod, companyName, applyUrl, applyEmail, category, isActive } = data;
  if (budgetMin != null && budgetMax != null && budgetMax < budgetMin) {
    return res.status(400).json({ error: "budgetMax must be at least budgetMin" });
  }

  const expiresAt = requestedExpiry
    ? new Date(requestedExpiry)
    : new Date(Date.now() + DEFAULT_OPPORTUNITY_LIFETIME_MS);
  if (expiresAt <= new Date()) return res.status(400).json({ error: "The opportunity end date must be in the future" });
  if (expiresAt.getTime() > Date.now() + 366 * 24 * 60 * 60_000) {
    return res.status(400).json({ error: "The opportunity end date must be within one year" });
  }
  const isSuspicious = SCAM_PATTERNS.some((pattern) => pattern.test(`${title} ${description} ${feeDetails ?? ""}`));

  const [job] = await db.insert(jobsTable).values({
    authorId: viewerId,
    title,
    description,
    type,
    skills: JSON.stringify(normalizeSkills(skills)),
    compensation: compensation || null,
    feeDetails: feeDetails || null,
    remote: remote ?? true,
    location: location || null,
    isPaid: isPaid ?? false,
    budget: budget ?? budgetMin ?? null,
    budgetMin: budgetMin ?? budget ?? null,
    budgetMax: budgetMax ?? null,
    budgetCurrency: budgetCurrency?.toUpperCase() ?? null,
    budgetPeriod: budgetPeriod ?? null,
    companyName: companyName || null,
    applyUrl: applyUrl || null,
    applyEmail: applyEmail || null,
    category: category || null,
    isActive: isActive ?? true,
    expiresAt,
    isApproved: !isSuspicious,
    moderationStatus: isSuspicious ? "under_review" : "published",
  }).returning();

  if (isSuspicious) {
    const admins = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(inArray(usersTable.role, ["admin", "super_admin"]));
    await Promise.all(admins.map((admin) => notify({
      userId: admin.id,
      actorId: 0,
      type: "admin_alert",
      title: "Job listing needs review",
      message: `Potential upfront-fee language was detected in job listing "${String(title).slice(0, 120)}" (job #${job.id}).`,
      url: "/admin?tab=content",
    })));
  }

  const enriched = await enrichJob(job, viewerId);
  try {
    const { dispatchWebhook } = await import("../features/distribution/webhooks.service");
    void dispatchWebhook({
      userId: viewerId,
      event: "job.created",
      data: { jobId: job.id, title: job.title, type: job.type, isPaid: job.isPaid },
    });
  } catch { /* webhook is best-effort */ }
  return res.status(201).json({
    ...enriched,
    message: isSuspicious ? "Your listing is being reviewed" : undefined,
  });
});

const updateJobSchema = jobInputSchema.partial().refine(data => Object.keys(data).length > 0, "At least one field is required");

router.patch("/:id", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid opportunity id" });

  const parsed = updateJobSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid opportunity" });

  const [job] = await db.select().from(jobsTable).where(eq(jobsTable.id, id));
  if (!job) return res.status(404).json({ error: "Opportunity not found" });
  if (job.authorId !== viewerId) return res.status(403).json({ error: "Forbidden" });

  const data = parsed.data;
  const nextExpiry = data.expiresAt ? new Date(data.expiresAt) : job.expiresAt;
  if (data.expiresAt && (!nextExpiry || nextExpiry <= new Date())) {
    return res.status(400).json({ error: "The opportunity end date must be in the future" });
  }
  if (data.expiresAt && nextExpiry && nextExpiry.getTime() > Date.now() + 366 * 24 * 60 * 60_000) {
    return res.status(400).json({ error: "The opportunity end date must be within one year" });
  }
  if (data.isActive === true && (!nextExpiry || nextExpiry <= new Date())) {
    return res.status(400).json({ error: "Choose a future end date before reopening this opportunity" });
  }
  const { skills, expiresAt: requestedExpiry, ...jobFields } = data;
  const update: Partial<typeof jobsTable.$inferInsert> = {
    ...jobFields,
    ...(requestedExpiry ? { expiresAt: new Date(requestedExpiry) } : {}),
    ...(skills ? { skills: JSON.stringify(skills) } : {}),
  };
  const nextTitle = data.title ?? job.title;
  const nextDescription = data.description ?? job.description;
  const nextFeeDetails = data.feeDetails ?? job.feeDetails;
  const isSuspicious = SCAM_PATTERNS.some(pattern => pattern.test(`${nextTitle} ${nextDescription} ${nextFeeDetails ?? ""}`));
  if (isSuspicious) {
    update.isApproved = false;
    update.moderationStatus = "under_review";
  } else if (job.moderationStatus === "under_review") {
    // Scam-flagged listing edited clean is restored. (An admin "rejected"
    // listing stays rejected; only the automated flag auto-restores.)
    update.isApproved = true;
    update.moderationStatus = "published";
  }
  const nextBudgetMin = data.budgetMin ?? job.budgetMin;
  const nextBudgetMax = data.budgetMax ?? job.budgetMax;
  if (nextBudgetMin != null && nextBudgetMax != null && nextBudgetMax < nextBudgetMin) {
    return res.status(400).json({ error: "budgetMax must be at least budgetMin" });
  }
  if (data.budgetCurrency) update.budgetCurrency = data.budgetCurrency.toUpperCase();

  const [updated] = await db.update(jobsTable).set(update).where(eq(jobsTable.id, id)).returning();
  return res.json(await enrichJob(updated, viewerId));
});

router.delete("/:id", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid opportunity id" });

  const [job] = await db.select().from(jobsTable).where(eq(jobsTable.id, id));
  if (!job) return res.status(404).json({ error: "Opportunity not found" });
  if (job.authorId !== viewerId) return res.status(403).json({ error: "Forbidden" });

  // Applicants with a live stake (pending/accepted) are told the listing
  // is gone; rejected/cancelled/completed applications need no notice.
  const affected = await db.select({ applicantId: opportunityApplicationsTable.applicantId })
    .from(opportunityApplicationsTable)
    .where(and(
      eq(opportunityApplicationsTable.jobId, id),
      inArray(opportunityApplicationsTable.status, ["pending", "accepted"]),
    ));
  await db.transaction(async (tx) => {
    await tx.update(conversationsTable)
      .set({ opportunityId: null })
      .where(eq(conversationsTable.opportunityId, id));
    await tx.delete(opportunityApplicationsTable).where(eq(opportunityApplicationsTable.jobId, id));
    await tx.delete(jobsTable).where(eq(jobsTable.id, id));
  });
  await Promise.all([...new Set(affected.map(a => a.applicantId))].map(applicantId => notify({
    userId: applicantId,
    actorId: viewerId,
    type: "application_update",
    title: "Opportunity removed",
    message: `The opportunity "${job.title.slice(0, 100)}" you applied to was deleted by its poster.`,
    url: "/workspace?tab=applications",
  }).catch(() => {})));

  return res.json({ ok: true, deleted: true });
});

const applyOpportunitySchema = z.object({
  mode: z.enum(["apply", "apply_and_message"]),
  message: z.string().max(5_000).optional(),
  proposedBudget: z.number().finite().positive().max(10_000_000).optional(),
  proposedCurrency: z.string().regex(/^[A-Za-z]{3}$/).default("USD"),
});

router.post("/:id/apply", preventSpam("opportunity-apply", { max: 20, windowMs: 60_000, contentField: "message" }), async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid opportunity id" });

  const parsed = applyOpportunitySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid application" });
  const data = parsed.data;
  const now = new Date();
  const [job] = await db.select().from(jobsTable).where(and(
    eq(jobsTable.id, id),
    eq(jobsTable.isActive, true),
    eq(jobsTable.isApproved, true),
    eq(jobsTable.moderationStatus, "published"),
    or(
      gt(jobsTable.expiresAt, now),
      and(isNull(jobsTable.expiresAt), gt(jobsTable.createdAt, new Date(now.getTime() - DEFAULT_OPPORTUNITY_LIFETIME_MS))),
    ),
  ));
  if (!job) return res.status(404).json({ error: "Opportunity not found" });
  if (job.authorId === viewerId) return res.status(400).json({ error: "You cannot apply to your own opportunity" });
  // Blocks / banned / private guard: neither side may be banned or
  // deleted, the poster's profile must be public (a private profile's
  // listing is not open for applications), and a block in either
  // direction stops the application without revealing who blocked whom.
  const parties = await db.select({
    id: usersTable.id, isBanned: usersTable.isBanned,
    isDeleted: usersTable.isDeleted, profileVisibility: usersTable.profileVisibility,
  }).from(usersTable).where(inArray(usersTable.id, [viewerId, job.authorId]));
  const applicantRow = parties.find(u => u.id === viewerId);
  const ownerRow = parties.find(u => u.id === job.authorId);
  if (!applicantRow || applicantRow.isBanned || applicantRow.isDeleted) {
    return res.status(403).json({ error: "Your account cannot apply to opportunities" });
  }
  if (!ownerRow || ownerRow.isBanned || ownerRow.isDeleted || ownerRow.profileVisibility !== "public") {
    return res.status(404).json({ error: "Opportunity not found" });
  }
  if (await isBlockedBetween(viewerId, job.authorId)) {
    return res.status(403).json({ error: "You cannot apply to this opportunity" });
  }

  const [existing] = await db.select()
    .from(opportunityApplicationsTable)
    .where(and(eq(opportunityApplicationsTable.jobId, id), eq(opportunityApplicationsTable.applicantId, viewerId)));
  if (existing && !canReapply(existing.status)) {
    return res.status(409).json({ error: "You have already applied to this opportunity" });
  }

  // apply_and_message goes through the same DM gating as a normal DM
  // (block, message-request privacy, banned/deleted, dedupe to the
  // existing 1:1 thread) instead of inserting a raw accepted thread.
  let conversationId: number | null = null;
  if (data.mode === "apply_and_message") {
    try {
      const started = await startConversation(viewerId, job.authorId);
      if (started.requestStatus === "declined") {
        return res.status(403).json({ error: "This user is not accepting messages from you. You can still apply without a message." });
      }
      conversationId = started.conversationId;
      await db.update(conversationsTable).set({ opportunityId: id })
        .where(eq(conversationsTable.id, conversationId));
    } catch (error: any) {
      if (error?.message === "Forbidden") {
        return res.status(403).json({ error: "This user is not accepting messages from you. You can still apply without a message." });
      }
      if (error?.message === "RateLimited") {
        return res.status(429).json({ error: "You have too many unanswered message requests. Apply without a message or wait for replies." });
      }
      if (error?.message === "Not found") return res.status(404).json({ error: "Opportunity not found" });
      throw error;
    }
  }
  const result = await db.transaction(async (tx) => {
    if (existing) {
      // Re-apply after rejection/cancellation reopens the same row
      // (unique job+applicant); accepted/completed can never re-apply.
      const [application] = await tx.update(opportunityApplicationsTable).set({
        status: "pending",
        message: data.message?.trim() || null,
        proposedBudget: data.proposedBudget ?? null,
        proposedCurrency: data.proposedCurrency.toUpperCase(),
        conversationId: conversationId ?? existing.conversationId,
        completionRequestedById: null,
        completedAt: null,
        updatedAt: new Date(),
      }).where(eq(opportunityApplicationsTable.id, existing.id)).returning();
      return application;
    }
    const [application] = await tx.insert(opportunityApplicationsTable).values({
      jobId: id,
      applicantId: viewerId,
      message: data.message?.trim() || null,
      proposedBudget: data.proposedBudget ?? null,
      proposedCurrency: data.proposedCurrency.toUpperCase(),
      conversationId,
    }).returning();
    return application;
  });

  if (data.mode === "apply_and_message" && conversationId) {
    try {
      await sendMessage(viewerId, {
        conversationId,
        content: data.message?.trim() || `I would like to apply for ${job.title}.`,
      });
    } catch (error: any) {
      // Application is recorded; surface that the DM could not be sent
      // (e.g. a request is already awaiting acceptance) instead of
      // pretending both succeeded.
      if (error?.message === "RequestPending" || error?.message === "Forbidden") {
        await notify({ userId: job.authorId, actorId: viewerId, type: "application_update", title: "New opportunity application", message: `Someone applied to "${job.title.slice(0, 100)}".`, url: `/workspace?tab=applications&jobId=${id}` });
        return res.status(201).json({ application: result, conversationId, messageSent: false, messageError: "Your application was sent, but the message is awaiting acceptance." });
      }
      throw error;
    }
  }
  await notify({ userId: job.authorId, actorId: viewerId, type: "application_update", title: "New opportunity application", message: `Someone applied to "${job.title.slice(0, 100)}".`, url: `/workspace?tab=applications&jobId=${id}` });
  return res.status(201).json({ application: result, conversationId });
});

router.get("/applications", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const requestedJobId = req.query.jobId === undefined ? undefined : Number(req.query.jobId);
  if (requestedJobId !== undefined && (!Number.isInteger(requestedJobId) || requestedJobId <= 0)) {
    return res.status(400).json({ error: "Invalid opportunity id" });
  }
  const role = req.query.role as string | undefined;
  if (role !== undefined && !["owner", "applicant", "all"].includes(role)) {
    return res.status(400).json({ error: "role must be owner, applicant, or all" });
  }
  const status = req.query.status as string | undefined;
  if (status !== undefined && !["pending", "accepted", "rejected", "cancelled", "completed"].includes(status)) {
    return res.status(400).json({ error: "Invalid application status" });
  }
  const page = Math.max(1, parseInt(req.query.page as string) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit as string) || 20));
  const conditions: any[] = [
    role === "owner" ? eq(jobsTable.authorId, viewerId)
    : role === "applicant" ? eq(opportunityApplicationsTable.applicantId, viewerId)
    : or(eq(opportunityApplicationsTable.applicantId, viewerId), eq(jobsTable.authorId, viewerId))!,
  ];
  if (requestedJobId !== undefined) conditions.push(eq(opportunityApplicationsTable.jobId, requestedJobId));
  if (status) conditions.push(eq(opportunityApplicationsTable.status, status));

  const [applications, totalRows] = await Promise.all([
    db.select({
      id: opportunityApplicationsTable.id,
      jobId: opportunityApplicationsTable.jobId,
      applicantId: opportunityApplicationsTable.applicantId,
      message: opportunityApplicationsTable.message,
      proposedBudget: opportunityApplicationsTable.proposedBudget,
      proposedCurrency: opportunityApplicationsTable.proposedCurrency,
      status: opportunityApplicationsTable.status,
      conversationId: opportunityApplicationsTable.conversationId,
      completionRequestedById: opportunityApplicationsTable.completionRequestedById,
      completedAt: opportunityApplicationsTable.completedAt,
      createdAt: opportunityApplicationsTable.createdAt,
      updatedAt: opportunityApplicationsTable.updatedAt,
      jobTitle: jobsTable.title,
      jobAuthorId: jobsTable.authorId,
      jobIsActive: jobsTable.isActive,
      applicant: {
        id: usersTable.id,
        username: usersTable.username,
        displayName: usersTable.displayName,
        avatarUrl: usersTable.avatarUrl,
      },
    }).from(opportunityApplicationsTable)
      .innerJoin(jobsTable, eq(jobsTable.id, opportunityApplicationsTable.jobId))
      .innerJoin(usersTable, eq(usersTable.id, opportunityApplicationsTable.applicantId))
      .where(and(...conditions))
      .orderBy(desc(opportunityApplicationsTable.createdAt), desc(opportunityApplicationsTable.id))
      .limit(limit)
      .offset((page - 1) * limit),
    db.select({ total: count() }).from(opportunityApplicationsTable)
      .innerJoin(jobsTable, eq(jobsTable.id, opportunityApplicationsTable.jobId))
      .where(and(...conditions)),
  ]);
  const applicantBadges = await resolveTrustBadges(viewerId, applications.map(a => a.applicantId));
  const total = totalRows[0]?.total ?? 0;
  return res.json({
    applications: applications.map(application => ({
      ...application,
      applicant: { ...application.applicant, trustBadge: applicantBadges.get(application.applicantId) ?? null },
      isMine: application.applicantId === viewerId,
      isOwner: application.jobAuthorId === viewerId,
    })),
    total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)),
  });
});

router.patch("/applications/:applicationId", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const applicationId = Number(req.params.applicationId);
  if (!Number.isInteger(applicationId) || applicationId <= 0) return res.status(400).json({ error: "Invalid application id" });
  const action = req.body?.action;
  if (!["accepted", "rejected", "cancelled"].includes(action)) {
    return res.status(400).json({ error: "Action must be accepted, rejected, or cancelled" });
  }

  const result = await db.transaction(async tx => {
    const [application] = await tx.select().from(opportunityApplicationsTable)
      .where(eq(opportunityApplicationsTable.id, applicationId))
      .for("update");
    if (!application) return { kind: "missing" as const };
    const [job] = await tx.select().from(jobsTable).where(eq(jobsTable.id, application.jobId));
    if (!job) return { kind: "missing" as const };

    const isOwner = job.authorId === viewerId;
    const isApplicant = application.applicantId === viewerId;
    const decision = decideOpportunityApplication({
      status: application.status,
      action,
      isOwner,
      isApplicant,
    });
    if (decision === "forbidden") return { kind: "forbidden" as const };
    if (decision === "conflict") return { kind: "conflict" as const };
    if (action === "cancelled") {
      if (decision === "idempotent") return { kind: "updated" as const, application, room: null };

      const [updated] = await tx.update(opportunityApplicationsTable).set({
        status: "cancelled",
        updatedAt: new Date(),
      }).where(and(
        eq(opportunityApplicationsTable.id, applicationId),
        eq(opportunityApplicationsTable.status, application.status),
      )).returning();
      if (!updated) return { kind: "conflict" as const };
      const [room] = await tx.update(collaborationRoomsTable).set({ status: "cancelled", updatedAt: new Date() })
        .where(eq(collaborationRoomsTable.opportunityApplicationId, applicationId))
        .returning({ id: collaborationRoomsTable.id });
      return { kind: "updated" as const, application: updated, room: room ?? null };
    }

    if (decision === "idempotent") {
      const [room] = await tx.select().from(collaborationRoomsTable)
        .where(eq(collaborationRoomsTable.opportunityApplicationId, applicationId));
      if (room && room.status !== "cancelled") return { kind: "updated" as const, application, room };
      return { kind: "conflict" as const };
    }
    if (application.status !== "pending") return { kind: "conflict" as const };
    if (action === "accepted" && (!job.isActive || !job.isApproved || job.moderationStatus !== "published" ||
      isOpportunityExpired(job.expiresAt, job.createdAt))) {
      return { kind: "opportunity_closed" as const };
    }

    const [updated] = await tx.update(opportunityApplicationsTable).set({
      status: action,
      updatedAt: new Date(),
    }).where(and(
      eq(opportunityApplicationsTable.id, applicationId),
      eq(opportunityApplicationsTable.status, "pending"),
    )).returning();
    if (!updated) return { kind: "conflict" as const };
    if (action === "rejected") return { kind: "updated" as const, application: updated, room: null };

    const brief = [
      `Opportunity: ${job.title}`,
      job.description,
      job.feeDetails?.trim() ? `Fee and payment terms: ${job.feeDetails.trim()}` : "",
      application.proposedBudget !== null
        ? `Applicant's proposed fee: ${application.proposedCurrency} ${application.proposedBudget}`
        : "",
      application.message?.trim() ? `Applicant note: ${application.message.trim()}` : "",
    ].filter(Boolean).join("\n\n");
    await tx.insert(collaborationRoomsTable).values({
      requestId: null,
      opportunityApplicationId: applicationId,
      createdById: viewerId,
      title: job.title,
      brief,
    }).onConflictDoNothing({
      target: collaborationRoomsTable.opportunityApplicationId,
    });
    const [room] = await tx.select().from(collaborationRoomsTable)
      .where(eq(collaborationRoomsTable.opportunityApplicationId, applicationId));
    if (!room) throw new Error("Accepted application workspace could not be created");
    return { kind: "updated" as const, application: updated, room };
  });

  if (result.kind === "missing") return res.status(404).json({ error: "Application not found" });
  if (result.kind === "forbidden") return res.status(403).json({ error: "Only the opportunity owner can accept or reject applications; either participant can cancel" });
  if (result.kind === "conflict") return res.status(409).json({ error: "This application can no longer be changed" });
  if (result.kind === "opportunity_closed") return res.status(409).json({ error: "This opportunity is no longer available" });
  // Notify the other party of accept/reject/cancel decisions.
  const application = result.application;
  const recipientId = application.applicantId === viewerId
    ? undefined
    : application.applicantId;
  if (recipientId) {
    await notify({
      userId: recipientId,
      actorId: viewerId,
      type: "application_update",
      title: "Application update",
      message: `Your application was ${application.status}.`,
      url: "/workspace?tab=applications",
    }).catch(() => {});
  } else if (action === "cancelled") {
    const [jobRow] = await db.select({ authorId: jobsTable.authorId, title: jobsTable.title })
      .from(jobsTable).where(eq(jobsTable.id, application.jobId));
    if (jobRow && jobRow.authorId !== viewerId) {
      await notify({
        userId: jobRow.authorId,
        actorId: viewerId,
        type: "application_update",
        title: "Application withdrawn",
        message: `An applicant withdrew from "${jobRow.title.slice(0, 80)}".`,
        url: `/workspace?tab=applications&jobId=${application.jobId}`,
      }).catch(() => {});
    }
  }
  return res.json({ application: result.application, room: result.room });
});

router.post("/applications/:applicationId/completion", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const applicationId = Number(req.params.applicationId);
  if (!Number.isInteger(applicationId) || applicationId <= 0) return res.status(400).json({ error: "Invalid application id" });
  if (!["request", "confirm"].includes(req.body?.action)) return res.status(400).json({ error: "Action must be request or confirm" });

  const result = await db.transaction(async tx => {
    const [application] = await tx.select().from(opportunityApplicationsTable)
      .where(eq(opportunityApplicationsTable.id, applicationId))
      .for("update");
    if (!application) return { kind: "missing" as const };
    const [job] = await tx.select({ authorId: jobsTable.authorId }).from(jobsTable)
      .where(eq(jobsTable.id, application.jobId));
    if (!job) return { kind: "missing" as const };
    if (viewerId !== job.authorId && viewerId !== application.applicantId) return { kind: "forbidden" as const };
    const completionDecision = resolveCompletionAction({
      status: application.status,
      requestedById: application.completionRequestedById,
      actorId: viewerId,
      action: req.body.action,
    });
    if (completionDecision === "completed") return { kind: "completed" as const, application };
    if (completionDecision === "conflict") return { kind: "conflict" as const };

    if (req.body.action === "request") {
      if (completionDecision === "confirmation_required") return { kind: "confirmation_required" as const };
      if (completionDecision === "already_requested") return { kind: "already_requested" as const };
      const [updated] = await tx.update(opportunityApplicationsTable).set({
        completionRequestedById: viewerId,
        updatedAt: new Date(),
      }).where(and(
        eq(opportunityApplicationsTable.id, applicationId),
        eq(opportunityApplicationsTable.status, "accepted"),
      )).returning();
      return updated ? { kind: "requested" as const, application: updated } : { kind: "conflict" as const };
    }

    if (completionDecision !== "complete") return { kind: "confirmation_required" as const };
    const completedAt = new Date();
    const [updated] = await tx.update(opportunityApplicationsTable).set({
      status: "completed",
      completedAt,
      updatedAt: completedAt,
    }).where(and(
      eq(opportunityApplicationsTable.id, applicationId),
      eq(opportunityApplicationsTable.status, "accepted"),
    )).returning();
    if (!updated) return { kind: "conflict" as const };
    await tx.update(collaborationRoomsTable).set({ status: "completed", updatedAt: completedAt })
      .where(eq(collaborationRoomsTable.opportunityApplicationId, applicationId));
    return { kind: "completed" as const, application: updated };
  });

  if (result.kind === "missing") return res.status(404).json({ error: "Application not found" });
  if (result.kind === "forbidden") return res.status(403).json({ error: "Forbidden" });
  if (result.kind === "conflict") return res.status(409).json({ error: "Only accepted applications can be marked complete" });
  if (result.kind === "confirmation_required") return res.status(409).json({ error: "The other participant must request completion before you confirm it" });
  if (result.kind === "already_requested") return res.status(409).json({ error: "Completion is awaiting confirmation from the other participant" });
  if (result.kind === "completed" || result.kind === "requested") {
    const [jobRow] = await db.select({ authorId: jobsTable.authorId }).from(jobsTable)
      .where(eq(jobsTable.id, result.application.jobId));
    const otherId = jobRow
      ? (viewerId === jobRow.authorId ? result.application.applicantId : jobRow.authorId)
      : null;
    if (otherId && otherId !== viewerId) {
      await notify({
        userId: otherId,
        actorId: viewerId,
        type: "workspace_update",
        title: result.kind === "completed" ? "Work completed" : "Completion requested",
        message: result.kind === "completed"
          ? "The opportunity work was marked complete."
          : "The other participant requested completion confirmation.",
        url: "/workspace?tab=applications",
      }).catch(() => {});
    }
  }
  return res.json({ application: result.application, completed: result.kind === "completed" });
});

// ── GET /my-matches - top matched opportunities for the logged-in creator ──────
router.get("/my-matches", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });

  // 1. Pull creator context in parallel
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60_000);
  const [userRow, cpRow, trustRow, topicFollowRows, recentPostRows] = await Promise.all([
    db.select({ identityType: usersTable.identityType, hireMeEnabled: usersTable.hireMeEnabled })
      .from(usersTable).where(eq(usersTable.id, viewerId)).limit(1),
    db.select({ skills: creatorProfilesTable.skills })
      .from(creatorProfilesTable).where(eq(creatorProfilesTable.userId, viewerId)).limit(1),
    db.select({ uti: userTrustScoresTable.uti, tier: userTrustScoresTable.tier })
      .from(userTrustScoresTable).where(eq(userTrustScoresTable.userId, viewerId)).limit(1),
    db.select({ topicId: topicFollowsTable.topicId })
      .from(topicFollowsTable).where(eq(topicFollowsTable.userId, viewerId)),
    db.select({ id: postsTable.id })
      .from(postsTable)
      .where(and(eq(postsTable.authorId, viewerId), gte(postsTable.createdAt, thirtyDaysAgo)))
      .limit(10),
  ]);

  // 2. Resolve topic names
  const topicIds = topicFollowRows.map(r => r.topicId);
  const topicNames: string[] = [];
  if (topicIds.length > 0) {
    const topicRows = await db.select({ name: topicsTable.name })
      .from(topicsTable).where(inArray(topicsTable.id, topicIds));
    topicNames.push(...topicRows.map(r => r.name));
  }

  const userSkills: string[] = normalizeSkills(cpRow[0]?.skills ?? "[]");
  const identityType = userRow[0]?.identityType ?? null;
  const trustUti = trustRow[0]?.uti ?? 0;
  const trustTier = trustRow[0]?.tier ?? "new";
  const recentPosts = Math.min(recentPostRows.length, 5);

  // 3. Pull active jobs
  const now = new Date();
  const blockedAuthors = [...await getMutualBlockSet(viewerId)];
  const matchConds: any[] = [
    eq(jobsTable.isActive, true), eq(jobsTable.isApproved, true),
    eq(jobsTable.moderationStatus, "published"),
    ne(jobsTable.authorId, viewerId),
    eq(usersTable.isBanned, false), eq(usersTable.isDeleted, false),
    eq(usersTable.profileVisibility, "public"),
    or(
      gt(jobsTable.expiresAt, now),
      and(isNull(jobsTable.expiresAt), gt(jobsTable.createdAt, new Date(now.getTime() - DEFAULT_OPPORTUNITY_LIFETIME_MS))),
    )!,
  ];
  if (blockedAuthors.length) matchConds.push(notInArray(jobsTable.authorId, blockedAuthors));
  const matchRows = await db.select({ job: jobsTable }).from(jobsTable)
    .innerJoin(usersTable, eq(usersTable.id, jobsTable.authorId))
    .where(and(...matchConds))
    .orderBy(desc(jobsTable.createdAt), desc(jobsTable.id))
    .limit(50);
  const jobs = matchRows.map(r => r.job);

  // 4. Score and rank
  const scored = jobs
    .map(job => {
      const { score, reasons } = scoreJobForCreator(
        job, userSkills, topicNames, identityType, trustUti, trustTier, recentPosts,
      );
      return { job, score, reasons };
    })
    .filter(r => r.score >= 20)
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);

  const enriched = await Promise.all(scored.map(async r => {
    const enrichedJob = await enrichJob(r.job, viewerId);
    // Same rule as the list: other people's contact/fee details are not
    // match-card data (this endpoint previously leaked both).
    return { ...enrichedJob, applyEmail: null, feeDetails: null, matchScore: r.score, matchReasons: r.reasons };
  }));

  return res.json({ matches: enriched });
});

// ── GET /:id/creator-matches - top creators matching a specific job ────────────
router.get("/:id/creator-matches", async (req, res) => {
  const viewerId = getViewerId(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });

  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const [job] = await db.select().from(jobsTable).where(eq(jobsTable.id, id));
  if (!job) return res.status(404).json({ error: "Not found" });
  // Matches are for the listing owner; non-public listings do not leak.
  if (job.authorId !== viewerId) return res.status(404).json({ error: "Not found" });

  const jobSkillsArr: string[] = normalizeSkills(job.skills);
  const jobText = `${job.title} ${job.description} ${job.category ?? ""} ${jobSkillsArr.join(" ")}`.toLowerCase();

  // Pull all hireable creators
  const hireableUsers = await db.select({
    id: usersTable.id,
    identityType: usersTable.identityType,
  }).from(creatorAvailabilityTable)
    .innerJoin(usersTable, and(
      eq(usersTable.id, creatorAvailabilityTable.userId),
      eq(usersTable.isDeleted, false),
      eq(usersTable.isBanned, false),
      eq(usersTable.showInSearch, true),
      eq(usersTable.profileVisibility, "public"),
    ))
    .where(and(
      eq(creatorAvailabilityTable.isPublic, true),
      or(eq(creatorAvailabilityTable.status, "available"), eq(creatorAvailabilityTable.status, "open_to_opportunities")),
    ))
    .limit(100);

  const now30 = new Date(Date.now() - 30 * 24 * 60 * 60_000);
  // Batched context (was 4-5 queries per creator: up to ~500 queries).
  const blocked = await getMutualBlockSet(viewerId);
  const eligible = hireableUsers.filter(u => u.id !== viewerId && !blocked.has(u.id));
  const eligibleIds = eligible.map(u => u.id);
  const [cpRows, trustRows, followRows, postRows] = eligibleIds.length ? await Promise.all([
    db.select({ userId: creatorProfilesTable.userId, skills: creatorProfilesTable.skills })
      .from(creatorProfilesTable).where(inArray(creatorProfilesTable.userId, eligibleIds)),
    db.select({ userId: userTrustScoresTable.userId, uti: userTrustScoresTable.uti, tier: userTrustScoresTable.tier })
      .from(userTrustScoresTable).where(inArray(userTrustScoresTable.userId, eligibleIds)),
    db.select({ userId: topicFollowsTable.userId, topicId: topicFollowsTable.topicId })
      .from(topicFollowsTable).where(inArray(topicFollowsTable.userId, eligibleIds)),
    db.select({ authorId: postsTable.authorId, total: count() })
      .from(postsTable)
      .where(and(inArray(postsTable.authorId, eligibleIds), gte(postsTable.createdAt, now30)))
      .groupBy(postsTable.authorId),
  ]) : [[], [], [], []];
  const topicIds = [...new Set(followRows.map(r => r.topicId))];
  const topicRows = topicIds.length
    ? await db.select({ id: topicsTable.id, name: topicsTable.name }).from(topicsTable).where(inArray(topicsTable.id, topicIds))
    : [];
  const topicNameById = new Map(topicRows.map(r => [r.id, r.name]));
  const skillsByUser = new Map(cpRows.map(r => [r.userId, normalizeSkills(r.skills)]));
  const trustByUser = new Map(trustRows.map(r => [r.userId, r]));
  const postsByUser = new Map(postRows.map(r => [r.authorId, Number(r.total)]));
  const topicsByUser = new Map<number, string[]>();
  for (const row of followRows) {
    const name = topicNameById.get(row.topicId);
    if (name) topicsByUser.set(row.userId, [...(topicsByUser.get(row.userId) ?? []), name]);
  }
  const scored = eligible.map(u => {
    const trust = trustByUser.get(u.id);
    const { score, reasons } = scoreCreatorForJob(
      jobSkillsArr, jobText, skillsByUser.get(u.id) ?? [], topicsByUser.get(u.id) ?? [],
      u.identityType, trust?.uti ?? 0, trust?.tier ?? "new",
      Math.min(postsByUser.get(u.id) ?? 0, 5),
    );
    return { userId: u.id, score, reasons };
  });

  const top = scored.filter(r => r.score >= 10).sort((a, b) => b.score - a.score).slice(0, 8);
  const enriched = await Promise.all(top.map(async r => {
    const user = await getUserWithCounts(r.userId, viewerId);
    return { ...user, matchScore: r.score, matchReasons: r.reasons };
  }));

  return res.json({ creators: enriched.filter(Boolean) });
});

router.get("/creators", async (req, res) => {
  const viewerId = getViewerId(req);
  const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 12, 1), 50);
  const page = Math.max(parseInt(req.query.page as string) || 1, 1);
  const skill = (req.query.skill as string | undefined)?.trim();

  const conds: any[] = [
    eq(creatorAvailabilityTable.isPublic, true),
    or(eq(creatorAvailabilityTable.status, "available"), eq(creatorAvailabilityTable.status, "open_to_opportunities")),
  ];
  if (skill) {
    const pattern = likePattern(skill);
    conds.push(or(
      ilike(creatorAvailabilityTable.availableFor, pattern),
      ilike(usersTable.bio, pattern),
      ilike(usersTable.headline, pattern),
      ilike(creatorProfilesTable.skills, pattern),
    ));
  }
  // Rates are earnings data: withheld while creator income is off.
  const earningsOn = await isFeatureEnabled("creator_income_enabled");
  const baseQuery = () => db
    .select({
      id: usersTable.id,
      username: usersTable.username,
      displayName: usersTable.displayName,
      avatarUrl: usersTable.avatarUrl,
      bio: usersTable.bio,
      ratePerHour: creatorAvailabilityTable.ratePerHour,
      currency: creatorAvailabilityTable.currency,
      hoursPerWeek: creatorAvailabilityTable.hoursPerWeek,
      status: creatorAvailabilityTable.status,
    })
    .from(creatorAvailabilityTable)
    .innerJoin(usersTable, and(
      eq(usersTable.id, creatorAvailabilityTable.userId),
      eq(usersTable.isDeleted, false),
      eq(usersTable.isBanned, false),
      eq(usersTable.showInSearch, true),
      eq(usersTable.profileVisibility, "public"),
    ))
    .leftJoin(creatorProfilesTable, eq(creatorProfilesTable.userId, usersTable.id))
    .where(and(...conds))
    .orderBy(desc(creatorAvailabilityTable.updatedAt), desc(usersTable.id));
  const [creators, totalRows] = await Promise.all([
    baseQuery().limit(limit).offset((page - 1) * limit),
    db.select({ total: count() }).from(creatorAvailabilityTable)
      .innerJoin(usersTable, and(
        eq(usersTable.id, creatorAvailabilityTable.userId),
        eq(usersTable.isDeleted, false),
        eq(usersTable.isBanned, false),
        eq(usersTable.showInSearch, true),
        eq(usersTable.profileVisibility, "public"),
      ))
      .leftJoin(creatorProfilesTable, eq(creatorProfilesTable.userId, usersTable.id))
      .where(and(...conds)),
  ]);

  const enriched = await Promise.all(creators.map(async (c) => {
    const user = await getUserWithCounts(c.id, viewerId);
    return user ? { ...user, availability: { status: c.status, ratePerHour: earningsOn ? c.ratePerHour : null, currency: c.currency, hoursPerWeek: c.hoursPerWeek } } : null;
  }));
  return res.json({ creators: enriched.filter(Boolean), total: totalRows[0]?.total ?? 0, page, limit });
});

router.get("/:id", async (req, res) => {
  const viewerId = getViewerId(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid opportunity id" });

  const [job] = await db.select().from(jobsTable).where(eq(jobsTable.id, id));
  if (!job) return res.status(404).json({ error: "Job not found" });
  // Non-public listings (inactive/unapproved/under review/expired) are
  // owner-only, including applyEmail and feeDetails.
  if (job.authorId !== viewerId && !isPublicJob(job)) {
    return res.status(404).json({ error: "Job not found" });
  }
  if (job.authorId !== viewerId) {
    const [author] = await db.select({
      isBanned: usersTable.isBanned, isDeleted: usersTable.isDeleted,
      profileVisibility: usersTable.profileVisibility,
    }).from(usersTable).where(eq(usersTable.id, job.authorId));
    if (!author || author.isBanned || author.isDeleted || author.profileVisibility !== "public") {
      return res.status(404).json({ error: "Job not found" });
    }
    if (viewerId && await isBlockedBetween(viewerId, job.authorId)) {
      return res.status(404).json({ error: "Job not found" });
    }
  }

  if (viewerId && job.authorId !== viewerId) {
    // Fire-and-forget view increment (non-blocking, never crashes the request)
    void db
      .update(jobsTable)
      .set({ viewCount: sql`${jobsTable.viewCount} + 1` })
      .where(eq(jobsTable.id, id))
      .catch(() => undefined);
  }

  const enriched = await enrichJob(job, viewerId);
  // Contact email + fee terms go to the owner and to an accepted
  // applicant (who needs them to do the work), not every viewer of a
  // public listing. applyUrl stays public: it is the external apply path.
  let canSeeContact = job.authorId === viewerId;
  if (!canSeeContact && viewerId) {
    const [application] = await db.select({ status: opportunityApplicationsTable.status })
      .from(opportunityApplicationsTable)
      .where(and(
        eq(opportunityApplicationsTable.jobId, id),
        eq(opportunityApplicationsTable.applicantId, viewerId),
      ));
    canSeeContact = application?.status === "accepted" || application?.status === "completed";
  }
  return res.json(canSeeContact ? enriched : { ...enriched, applyEmail: null, feeDetails: null });
});

router.post("/:id/click", async (req, res) => {
  const viewerId = getViewerId(req);
  if (!viewerId) return res.status(401).json({ error: "Unauthorized" });
  const id = parseInt(req.params.id);
  if (Number.isNaN(id)) return res.status(400).json({ error: "Invalid id" });
  const [job] = await db.select().from(jobsTable).where(eq(jobsTable.id, id));
  if (!job || (job.authorId !== viewerId && !isPublicJob(job))) {
    return res.status(404).json({ error: "Job not found" });
  }
  if (job.authorId !== viewerId) {
    await db
      .update(jobsTable)
      .set({ clickCount: sql`${jobsTable.clickCount} + 1` })
      .where(eq(jobsTable.id, id));
  }
  return res.json({ ok: true });
});

export default router;
