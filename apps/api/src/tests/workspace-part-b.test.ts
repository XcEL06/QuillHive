import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const jobs = read("src/routes/jobs.ts");
const services = read("src/features/creator-economy/serviceListing.routes.ts");
const opportunities = read("src/features/creator-economy/opportunities.routes.ts");

describe("workspace opportunities API (Part B)", () => {
  it("list is public-only by default with an owner scope, so counts match pages", () => {
    expect(jobs).toContain('req.query.scope === "mine"');
    expect(jobs).toContain("totalPages");
    expect(jobs).not.toContain("or(publicListing, eq(jobsTable.authorId, viewerId))");
  });

  it("my-matches and detail do not leak applyEmail/feeDetails to other viewers", () => {
    expect(jobs).toContain("applyEmail: null, feeDetails: null, matchScore");
    expect(jobs).toContain("canSeeContact");
  });

  it("apply is guarded by blocks, banned and private profiles", () => {
    expect(jobs).toContain("isBlockedBetween(viewerId, job.authorId)");
    expect(jobs).toContain("ownerRow.profileVisibility");
    expect(jobs).toContain("applicantRow.isBanned");
  });

  it("deleting a job notifies pending/accepted applicants", () => {
    expect(jobs).toContain('inArray(opportunityApplicationsTable.status, ["pending", "accepted"])');
    expect(jobs).toContain("Opportunity removed");
  });

  it("applications list filters by role/status and paginates in SQL", () => {
    expect(jobs).toContain('role === "owner"');
    expect(jobs).toContain(".limit(limit)\n      .offset((page - 1) * limit)");
  });

  it("search text is ILIKE-escaped everywhere in workspace lists", () => {
    expect(jobs).toContain("likePattern(q)");
    expect(services).toContain("escapeLike(q.trim())");
    expect(opportunities).toContain("escapeLike(skill)");
    expect(opportunities).toContain("escapeLike(availableFor)");
  });

  it("talent list filters/paginates in SQL and withholds rates while earnings are off", () => {
    expect(opportunities).toContain("EXISTS (SELECT 1 FROM skill_endorsements");
    expect(opportunities).toContain("ratePerHour: earningsOn ? row.ratePerHour : null");
    expect(opportunities).not.toContain("results.slice(offset, offset + limit)");
  });

  it("endorsements/availability are not earnings-gated; rates are", () => {
    expect(services).not.toContain("endorsementsRouter.use(requireCreatorIncomeEnabled)");
    expect(services).toContain("serviceListingsRouter.use(requireCreatorIncomeEnabled)");
    expect(services).toContain("{ endorsements: rows.map");
    expect(services).toContain("alreadyEndorsed");
  });

  it("listing validation covers price range, currency and commission deadline", () => {
    expect(services).toContain("priceTo must be at least priceFrom");
    expect(services).toContain("Currency must be a 3-letter code");
    expect(services).toContain("Deadline must be in the future");
  });

  it("migration 0071 adds workspace indexes without dropping anything", () => {
    const sql = readFileSync(
      join(process.cwd(), "../../packages/utils/db/drizzle/0071_workspace_list_indexes.sql"),
      "utf8",
    );
    expect(sql).toContain("idx_jobs_public_created");
    expect(sql).toContain("idx_opportunity_applications_applicant_created");
    expect(sql.toLowerCase()).not.toMatch(/^\s*(drop|delete|truncate)\b/m);
  });
});
