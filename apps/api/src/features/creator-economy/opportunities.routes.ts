import { Router } from "express";
import { z } from "zod";
import { optionalAuth } from "../../middleware/admin";
import { validateQuery } from "../../middleware/validate";
import { db } from "@workspace/db";
import {
  usersTable,
  creatorAvailabilityTable,
  creatorProfilesTable,
  skillEndorsementsTable,
  serviceListingsTable,
  userTopicAffinityTable,
} from "@workspace/db/schema";
import { eq, and, inArray, sql, desc, gt, or, count, notInArray } from "drizzle-orm";
import { logger } from "../../lib/logger";
import { isFeatureEnabled } from "../../lib/featureFlags";
import { getMutualBlockSet } from "../safety/blocks.service";

export const opportunitiesRouter = Router();

function parseStringArray(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch (err) {
    logger.warn({ err }, "Invalid creator availability categories; returning an empty list");
    return [];
  }
}

export function escapeLike(value: string): string {
  return value.replace(/[%_\\]/g, "\\$&");
}

const listQuerySchema = z.object({
  skill: z.string().trim().max(60).optional(),
  availableFor: z.string().trim().max(80).optional(),
  maxRate: z.coerce.number().positive().max(10000).optional(),
  maxRateCurrency: z.string().regex(/^[A-Za-z]{3}$/).default("USD"),
  minEndorsements: z.coerce.number().int().min(0).max(500).default(0),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * GET /api/opportunities — creators open to opportunities (talent list).
 * Filtering, ordering, counting and pagination happen in SQL; only the
 * returned page is enriched (endorsements, profile skills, listings,
 * affinity). Previously every available creator was loaded and filtered
 * / sorted / sliced in JS.
 *
 * Earnings coherence: availability, skills and endorsements are not
 * earnings and stay listed while creator income is off; the hourly
 * rate (and paid service-listing previews) are withheld then, and a
 * maxRate filter is ignored rather than applied to hidden rates.
 */
opportunitiesRouter.get(
  "/opportunities",
  optionalAuth,
  validateQuery(listQuerySchema),
  async (req, res) => {
    const { skill, availableFor, maxRate, maxRateCurrency, minEndorsements, limit, offset } =
      req.query as unknown as z.infer<typeof listQuerySchema>;
    const viewerId: number | null = (req as any).userId ?? null;
    const earningsOn = await isFeatureEnabled("creator_income_enabled");

    const conds: any[] = [
      or(
        eq(creatorAvailabilityTable.status, "available"),
        eq(creatorAvailabilityTable.status, "open_to_opportunities"),
      )!,
      eq(creatorAvailabilityTable.isPublic, true),
      eq(usersTable.isDeleted, false),
      eq(usersTable.isBanned, false),
      eq(usersTable.showInSearch, true),
      eq(usersTable.profileVisibility, "public"),
    ];
    if (viewerId) {
      const blocked = [...await getMutualBlockSet(viewerId)];
      if (blocked.length) conds.push(notInArray(usersTable.id, blocked));
    }
    if (maxRate != null && earningsOn) {
      // Same-currency comparison only.
      conds.push(sql`upper(${creatorAvailabilityTable.currency}) = ${maxRateCurrency.toUpperCase()} AND ${creatorAvailabilityTable.ratePerHour} <= ${maxRate}`);
    }
    if (availableFor) {
      conds.push(sql`${creatorAvailabilityTable.availableFor} ILIKE ${"%" + escapeLike(availableFor) + "%"}`);
    }
    if (skill) {
      const pattern = `%${escapeLike(skill)}%`;
      // Endorsed skill, self-reported profile skill, service-listing
      // skill, or available-for category all count.
      conds.push(or(
        sql`EXISTS (SELECT 1 FROM skill_endorsements se WHERE se.to_user_id = ${usersTable.id} AND se.skill ILIKE ${pattern})`,
        sql`EXISTS (SELECT 1 FROM creator_profiles cp WHERE cp.user_id = ${usersTable.id} AND cp.skills ILIKE ${pattern})`,
        sql`EXISTS (SELECT 1 FROM service_listings sl WHERE sl.creator_id = ${usersTable.id} AND sl.is_active = true AND sl.skills ILIKE ${pattern})`,
        sql`${creatorAvailabilityTable.availableFor} ILIKE ${pattern}`,
      ));
    }
    if (minEndorsements > 0) {
      conds.push(sql`(SELECT count(*) FROM skill_endorsements se WHERE se.to_user_id = ${usersTable.id}) >= ${minEndorsements}`);
    }

    const endorsementTotal = sql<number>`(SELECT count(*)::int FROM skill_endorsements se WHERE se.to_user_id = ${usersTable.id})`;
    const base = () => db
      .select({
        userId: usersTable.id,
        username: usersTable.username,
        displayName: usersTable.displayName,
        avatarUrl: usersTable.avatarUrl,
        bio: usersTable.bio,
        status: creatorAvailabilityTable.status,
        availableFor: creatorAvailabilityTable.availableFor,
        hoursPerWeek: creatorAvailabilityTable.hoursPerWeek,
        ratePerHour: creatorAvailabilityTable.ratePerHour,
        currency: creatorAvailabilityTable.currency,
        timezone: creatorAvailabilityTable.timezone,
        publicNote: creatorAvailabilityTable.publicNote,
        updatedAt: creatorAvailabilityTable.updatedAt,
        totalEndorsements: endorsementTotal,
      })
      .from(creatorAvailabilityTable)
      .innerJoin(usersTable, eq(usersTable.id, creatorAvailabilityTable.userId))
      .where(and(...conds));

    const [rows, totalRows] = await Promise.all([
      base()
        .orderBy(desc(endorsementTotal), desc(creatorAvailabilityTable.updatedAt), desc(usersTable.id))
        .limit(limit)
        .offset(offset),
      db.select({ total: count() }).from(creatorAvailabilityTable)
        .innerJoin(usersTable, eq(usersTable.id, creatorAvailabilityTable.userId))
        .where(and(...conds)),
    ]);
    const total = totalRows[0]?.total ?? 0;
    const userIds = rows.map(r => r.userId);
    if (!userIds.length) return res.json({ creators: [], total, limit, offset });

    // ── Enrich only this page ──────────────────────────────────────────
    const [endorsements, profiles, listings] = await Promise.all([
      db.select({
        toUserId: skillEndorsementsTable.toUserId,
        skill: skillEndorsementsTable.skill,
        count: sql<number>`cast(count(*) as int)`,
      }).from(skillEndorsementsTable)
        .where(inArray(skillEndorsementsTable.toUserId, userIds))
        .groupBy(skillEndorsementsTable.toUserId, skillEndorsementsTable.skill),
      db.select({ userId: creatorProfilesTable.userId, skills: creatorProfilesTable.skills })
        .from(creatorProfilesTable)
        .where(inArray(creatorProfilesTable.userId, userIds)),
      earningsOn
        ? db.select({
            creatorId: serviceListingsTable.creatorId,
            id: serviceListingsTable.id,
            title: serviceListingsTable.title,
            category: serviceListingsTable.category,
            pricingModel: serviceListingsTable.pricingModel,
            priceFrom: serviceListingsTable.priceFrom,
            priceTo: serviceListingsTable.priceTo,
            currency: serviceListingsTable.currency,
            skills: serviceListingsTable.skills,
          }).from(serviceListingsTable)
            .where(and(inArray(serviceListingsTable.creatorId, userIds), eq(serviceListingsTable.isActive, true)))
            .orderBy(desc(serviceListingsTable.createdAt))
        : Promise.resolve([]),
    ]);

    const endorseMap = new Map<number, Map<string, number>>();
    for (const row of endorsements) {
      if (!endorseMap.has(row.toUserId)) endorseMap.set(row.toUserId, new Map());
      endorseMap.get(row.toUserId)!.set(row.skill.toLowerCase(), Number(row.count));
    }
    const profileSkills = new Map(profiles.map(p => [p.userId, parseStringArray(p.skills)]));
    const listingMap = new Map<number, Array<(typeof listings)[number]>>();
    for (const l of listings) {
      if (!listingMap.has(l.creatorId)) listingMap.set(l.creatorId, []);
      listingMap.get(l.creatorId)!.push(l);
    }

    // Viewer affinity for this page only (a match badge signal; global
    // ordering is endorsements/recency in SQL).
    const affinityMap = new Map<number, number>();
    if (viewerId) {
      try {
        const viewerAffinity = await db
          .select({ topicId: userTopicAffinityTable.topicId, score: userTopicAffinityTable.affinityScore })
          .from(userTopicAffinityTable)
          .where(and(eq(userTopicAffinityTable.userId, viewerId), gt(userTopicAffinityTable.affinityScore, 0.2)))
          .limit(20);
        if (viewerAffinity.length) {
          const topicScoreMap = new Map(viewerAffinity.map(a => [a.topicId, a.score]));
          const creatorAffinity = await db
            .select({ userId: userTopicAffinityTable.userId, topicId: userTopicAffinityTable.topicId, score: userTopicAffinityTable.affinityScore })
            .from(userTopicAffinityTable)
            .where(and(
              inArray(userTopicAffinityTable.userId, userIds),
              inArray(userTopicAffinityTable.topicId, [...topicScoreMap.keys()]),
            ));
          for (const row of creatorAffinity) {
            const overlap = Math.min(row.score, topicScoreMap.get(row.topicId) ?? 0);
            affinityMap.set(row.userId, (affinityMap.get(row.userId) ?? 0) + overlap);
          }
        }
      } catch (err) {
        logger.warn({ err }, "Creator affinity unavailable; listing without match scores");
      }
    }

    const creators = rows.map(row => {
      const counts = endorseMap.get(row.userId) ?? new Map<string, number>();
      // Self-reported skills show even with zero endorsements; endorsed
      // skills not on the profile show too. Counts match case-insensitively.
      const skillNames = new Map<string, string>();
      for (const sk of profileSkills.get(row.userId) ?? []) skillNames.set(sk.toLowerCase(), sk);
      for (const sk of counts.keys()) if (!skillNames.has(sk)) skillNames.set(sk, sk);
      const skills = [...skillNames.entries()]
        .map(([lower, display]) => ({ skill: display, endorsements: counts.get(lower) ?? 0 }))
        .sort((a, b) => b.endorsements - a.endorsements || a.skill.localeCompare(b.skill));
      return {
        user: {
          id: row.userId, username: row.username, displayName: row.displayName,
          avatarUrl: row.avatarUrl, bio: row.bio,
        },
        availability: {
          status: row.status,
          availableFor: parseStringArray(row.availableFor),
          hoursPerWeek: row.hoursPerWeek,
          ratePerHour: earningsOn ? row.ratePerHour : null,
          currency: row.currency ?? "USD",
          timezone: row.timezone,
          publicNote: row.publicNote,
          updatedAt: row.updatedAt,
        },
        skills,
        totalEndorsements: Number(row.totalEndorsements ?? 0),
        listings: (listingMap.get(row.userId) ?? []).slice(0, 3),
        affinityScore: Math.round((affinityMap.get(row.userId) ?? 0) * 100) / 100,
      };
    });

    return res.json({ creators, total, limit, offset });
  },
);
