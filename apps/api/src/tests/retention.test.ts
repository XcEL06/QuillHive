import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: { execute: vi.fn() } }));
vi.mock("../middleware/admin", () => ({
  requirePermission: (_permission: string) => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import { retentionBucket, shapeRetention } from "../features/admin/retention.routes";

describe("retention shaping", () => {
  it("computes rates only when a cohort is old enough to be eligible", () => {
    expect(retentionBucket(3, 10)).toEqual({ eligible: 10, retained: 3, rate: 30 });
    expect(retentionBucket(0, 0)).toEqual({ eligible: 0, retained: 0, rate: null });
    expect(retentionBucket(1, 3).rate).toBe(33.3);
  });

  it("aggregates weekly cohorts into overall D1/D7/D30", () => {
    const shaped = shapeRetention([
      {
        cohort_week: "2026-12-21T00:00:00.000Z",
        cohort_size: 10,
        d1_eligible: 10, d1_retained: 4,
        d7_eligible: 0, d7_retained: 0,
        d30_eligible: 0, d30_retained: 0,
      },
      {
        cohort_week: "2026-11-16T00:00:00.000Z",
        cohort_size: 20,
        d1_eligible: 20, d1_retained: 6,
        d7_eligible: 20, d7_retained: 5,
        d30_eligible: 20, d30_retained: 2,
      },
    ]);
    expect(shaped.cohorts[0].cohortWeek).toBe("2026-12-21");
    expect(shaped.cohorts[0].d7.rate).toBeNull();
    expect(shaped.overall.cohortSize).toBe(30);
    expect(shaped.overall.d1).toEqual({ eligible: 30, retained: 10, rate: 33.3 });
    expect(shaped.overall.d7).toEqual({ eligible: 20, retained: 5, rate: 25 });
    expect(shaped.overall.d30).toEqual({ eligible: 20, retained: 2, rate: 10 });
  });
});
