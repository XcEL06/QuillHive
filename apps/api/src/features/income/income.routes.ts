import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { incomeLogsTable } from "@workspace/db/schema";
import { eq, and, desc, gte, lte, sql, notInArray } from "drizzle-orm";
import { requireAuth } from "../../middleware/admin";
import { validateBody, validateParams, validateQuery } from "../../middleware/validate";
import { requireCreatorIncomeEnabled } from "../../middleware/creatorIncome";

export const incomeRouter = Router();
incomeRouter.use(requireCreatorIncomeEnabled);

// Legacy rows where platform revenue (boost/ad purchases by this user) was
// logged as the user's income. They are spend, not income, and are excluded
// from every income total.
const PLATFORM_REVENUE_SOURCES = ["boost", "ad_campaign"];

const createIncomeSchema = z.object({
  amount: z.number().positive(),
  currency: z.string().length(3).default("USD"),
  source: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  date: z.string().datetime(),
});

const idParams = z.object({ id: z.coerce.number().int().positive() });

incomeRouter.get("/", requireAuth, validateQuery(z.object({
  year: z.coerce.number().int().optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
})), async (req: any, res) => {
  const { year, month, limit, offset } = req.query;

  const conditions: any[] = [
    eq(incomeLogsTable.userId, req.currentUser.id),
    notInArray(incomeLogsTable.source, PLATFORM_REVENUE_SOURCES),
  ];
  if (year) {
    const start = new Date(year, (month ? month - 1 : 0), 1);
    const end = month ? new Date(year, month, 0, 23, 59, 59) : new Date(year, 11, 31, 23, 59, 59);
    conditions.push(gte(incomeLogsTable.date, start));
    conditions.push(lte(incomeLogsTable.date, end));
  }

  const [rows, totalRows] = await Promise.all([
    db.select().from(incomeLogsTable).where(and(...conditions)).orderBy(desc(incomeLogsTable.date)).limit(limit).offset(offset),
    // Per-currency totals: never sum different currencies into one number.
    db.select({
      currency: incomeLogsTable.currency,
      totalCents: sql<number>`COALESCE(SUM(round(${incomeLogsTable.amount}::numeric * 100)), 0)::bigint`,
    }).from(incomeLogsTable).where(and(...conditions)).groupBy(incomeLogsTable.currency),
  ]);

  const totalsByCurrency = totalRows.map((r) => ({
    currency: r.currency.toUpperCase(),
    totalCents: Number(r.totalCents),
    total: Number(r.totalCents) / 100,
  }));
  return res.json({
    logs: rows,
    totalsByCurrency,
    // Back-compat single total only when there is exactly one currency.
    total: totalsByCurrency.length === 1 ? totalsByCurrency[0].total : 0,
  });
});

incomeRouter.post("/", requireAuth, validateBody(createIncomeSchema), async (req: any, res) => {
  const [log] = await db.insert(incomeLogsTable).values({
    userId: req.currentUser.id,
    amount: req.body.amount,
    currency: req.body.currency,
    source: req.body.source,
    description: req.body.description,
    date: new Date(req.body.date),
  }).returning();
  return res.status(201).json(log);
});

incomeRouter.delete("/:id", requireAuth, validateParams(idParams), async (req: any, res) => {
  const [log] = await db.select().from(incomeLogsTable).where(and(eq(incomeLogsTable.id, Number(req.params.id)), eq(incomeLogsTable.userId, req.currentUser.id)));
  if (!log) return res.status(404).json({ error: "Not found" });
  await db.delete(incomeLogsTable).where(eq(incomeLogsTable.id, log.id));
  return res.json({ ok: true });
});

incomeRouter.get("/summary", requireAuth, async (req: any, res) => {
  const currentYear = new Date().getFullYear();
  const base = and(
    eq(incomeLogsTable.userId, req.currentUser.id),
    notInArray(incomeLogsTable.source, PLATFORM_REVENUE_SOURCES),
    gte(incomeLogsTable.date, new Date(currentYear, 0, 1)),
  );
  const monthlyRows = await db
    .select({
      month: sql<string>`to_char(${incomeLogsTable.date}, 'YYYY-MM')`,
      currency: incomeLogsTable.currency,
      totalCents: sql<number>`COALESCE(SUM(round(${incomeLogsTable.amount}::numeric * 100)), 0)::bigint`,
      count: sql<number>`COUNT(*)::int`,
    })
    .from(incomeLogsTable)
    .where(base)
    .groupBy(sql`to_char(${incomeLogsTable.date}, 'YYYY-MM')`, incomeLogsTable.currency)
    .orderBy(sql`to_char(${incomeLogsTable.date}, 'YYYY-MM')`);

  const yearRows = await db
    .select({
      currency: incomeLogsTable.currency,
      totalCents: sql<number>`COALESCE(SUM(round(${incomeLogsTable.amount}::numeric * 100)), 0)::bigint`,
    })
    .from(incomeLogsTable)
    .where(base)
    .groupBy(incomeLogsTable.currency);

  const yearTotalsByCurrency = yearRows.map((r) => ({
    currency: r.currency.toUpperCase(),
    totalCents: Number(r.totalCents),
    total: Number(r.totalCents) / 100,
  }));
  return res.json({
    yearTotalsByCurrency,
    yearTotal: yearTotalsByCurrency.length === 1 ? yearTotalsByCurrency[0].total : 0,
    monthly: monthlyRows.map(r => ({
      month: r.month,
      currency: r.currency.toUpperCase(),
      totalCents: Number(r.totalCents),
      total: Number(r.totalCents) / 100,
      count: r.count,
    })),
  });
});
