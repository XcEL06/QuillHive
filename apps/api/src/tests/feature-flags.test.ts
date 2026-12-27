import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const state = vi.hoisted(() => ({
  rows: [] as Array<{ key: string; value: string }>,
  inserted: [] as Array<{ key: string; value: string }>,
}));

vi.mock("@workspace/db", () => ({
  db: {
    select: () => ({ from: async () => state.rows }),
    insert: () => ({
      values: (v: { key: string; value: string }) => {
        state.inserted.push(v);
        return { onConflictDoNothing: async () => undefined };
      },
    }),
  },
}));

import {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_KEYS,
  getAllFeatureFlags,
  isFeatureEnabled,
  reloadFeatureFlags,
  seedFeatureFlags,
  validateFeatureFlagUpdates,
} from "../lib/featureFlags";
import { requireFeatureFlag } from "../middleware/featureFlag";

const EXPECTED_DEFAULTS: Record<string, boolean> = {
  registration_open: true,
  maintenance_mode: false,
  post_creation_enabled: true,
  quick_posts_enabled: true,
  ai_tools_enabled: false,
  polls_enabled: true,
  motion_enabled: false,
  chains_enabled: false,
  series_enabled: false,
  highlights_enabled: false,
  gallery_enabled: false,
  embed_enabled: false,
  creator_income_enabled: false,
  magic_link_enabled: false,
  google_oauth_enabled: false,
  github_oauth_enabled: false,
  passkey_enabled: false,
  referral_rewards_enabled: false,
  referral_program_enabled: false,
  quillhive_coins_enabled: false,
  identity_verification_enabled: false,
  phone_verification_enabled: false,
  ads_enabled: false,
  profile_cv_enabled: false,
  profile_cv_premium_only: false,
};

function mockRes() {
  const res: any = { status: vi.fn(() => res), json: vi.fn(() => res) };
  return res;
}

describe("feature flag defaults", () => {
  beforeEach(async () => {
    state.rows = [];
    state.inserted = [];
    await reloadFeatureFlags();
  });

  it("defines a default for every flag, creator earnings off", () => {
    expect(Object.keys(DEFAULT_FEATURE_FLAGS).sort()).toEqual([...FEATURE_FLAG_KEYS].sort());
    expect(DEFAULT_FEATURE_FLAGS).toEqual(EXPECTED_DEFAULTS);
    expect(DEFAULT_FEATURE_FLAGS.creator_income_enabled).toBe(false);
  });

  it("getAllFeatureFlags returns defaults when no rows exist", async () => {
    expect(await getAllFeatureFlags()).toEqual(EXPECTED_DEFAULTS);
  });

  it("stored rows override defaults in both directions", async () => {
    state.rows = [
      { key: "creator_income_enabled", value: "true" },
      { key: "post_creation_enabled", value: "false" },
      { key: "ads_enabled", value: "true" },
    ];
    await reloadFeatureFlags();
    const flags = await getAllFeatureFlags();
    expect(flags.creator_income_enabled).toBe(true);
    expect(flags.post_creation_enabled).toBe(false);
    expect(flags.ads_enabled).toBe(true);
    expect(await isFeatureEnabled("creator_income_enabled")).toBe(true);
    expect(await isFeatureEnabled("gallery_enabled")).toBe(false);
  });

  it("seedFeatureFlags seeds every flag with its code default", async () => {
    await seedFeatureFlags();
    expect(state.inserted).toHaveLength(FEATURE_FLAG_KEYS.length);
    for (const row of state.inserted) {
      expect(row.value).toBe(String(EXPECTED_DEFAULTS[row.key]));
    }
    expect(state.inserted.find((r) => r.key === "creator_income_enabled")?.value).toBe("false");
  });
});

describe("validateFeatureFlagUpdates", () => {
  it("accepts boolean updates for known flags", () => {
    expect(validateFeatureFlagUpdates({ creator_income_enabled: true })).toEqual({
      ok: true,
      updates: { creator_income_enabled: true },
    });
    expect(validateFeatureFlagUpdates({ ads_enabled: false }).ok).toBe(true);
  });

  it('rejects string "false" instead of silently turning the flag on', () => {
    const result = validateFeatureFlagUpdates({ creator_income_enabled: "false" });
    expect(result.ok).toBe(false);
  });

  it("rejects unknown flags, empty and non-object bodies", () => {
    expect(validateFeatureFlagUpdates({ nope_enabled: true }).ok).toBe(false);
    expect(validateFeatureFlagUpdates({}).ok).toBe(false);
    expect(validateFeatureFlagUpdates(null).ok).toBe(false);
    expect(validateFeatureFlagUpdates([{ ads_enabled: true }]).ok).toBe(false);
  });
});

describe("requireFeatureFlag both states for every flag", () => {
  beforeEach(async () => {
    state.rows = [];
    await reloadFeatureFlags();
  });

  it.each([...FEATURE_FLAG_KEYS])("%s: stored false blocks, stored true passes", async (key) => {
    state.rows = [{ key, value: "false" }];
    await reloadFeatureFlags();
    const resOff = mockRes();
    const nextOff = vi.fn();
    await requireFeatureFlag(key)({} as any, resOff, nextOff);
    expect(resOff.status).toHaveBeenCalledWith(403);
    expect(resOff.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: "feature_disabled", feature: key }),
    );
    expect(nextOff).not.toHaveBeenCalled();

    state.rows = [{ key, value: "true" }];
    await reloadFeatureFlags();
    const resOn = mockRes();
    const nextOn = vi.fn();
    await requireFeatureFlag(key)({} as any, resOn, nextOn);
    expect(nextOn).toHaveBeenCalledOnce();
    expect(resOn.status).not.toHaveBeenCalled();
  });
});

describe("earnings gating wiring", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

  it("blocks new earnings actions while off: checkout, balance, withdraw, income, services", () => {
    const payments = read("src/features/payments/payment.routes.ts");
    expect(payments).toContain('paymentRouter.post("/service/initiate", requireCreatorIncomeEnabled');
    expect(payments).toContain('paymentRouter.get("/earnings/balance", requireCreatorIncomeEnabled');
    expect(payments).toContain('paymentRouter.post("/earnings/withdraw", requireCreatorIncomeEnabled');
    expect(read("src/features/income/income.routes.ts")).toContain("incomeRouter.use(requireCreatorIncomeEnabled)");
    const services = read("src/features/creator-economy/serviceListing.routes.ts");
    expect(services).toContain("serviceListingsRouter.use(requireCreatorIncomeEnabled)");
    // Skills/endorsements/availability are not earnings: not gated.
    // Only the hourly rate is withheld while earnings are off.
    expect(services).not.toContain("endorsementsRouter.use(requireCreatorIncomeEnabled)");
    expect(services).toContain("ratePerHour: null");
  });

  it("keeps existing data admin-readable/processable and already-paid fulfilment ungated", () => {
    const payments = read("src/features/payments/payment.routes.ts");
    expect(payments).toContain('paymentRouter.get("/earnings/withdrawals/admin", requireAdmin');
    expect(payments).not.toContain('"/earnings/withdrawals/:id",\n  requireCreatorIncomeEnabled');
    expect(payments).toContain('paymentRouter.get("/service/verify", requireAuth');
    expect(payments).toContain('paymentRouter.post("/webhook"');
  });

  it("platform revenue (Boost, Create Ad, Promotions spending) is not earnings-gated", () => {
    expect(read("src/features/boost/boost.routes.ts")).not.toContain("requireCreatorIncomeEnabled");
    expect(read("src/features/ads/ad.routes.ts")).not.toContain("requireCreatorIncomeEnabled");
    const analytics = read("src/features/analytics/analytics.routes.ts");
    expect(analytics).toContain('analyticsRouter.get("/creator/spending", requireAuth');
    expect(analytics).toContain("creatorIncomeEnabled");
  });

  it("migration 0059 forces creator earnings off without touching earnings data", () => {
    const sql = readFileSync(
      join(process.cwd(), "../../packages/utils/db/drizzle/0059_creator_earnings_default_off.sql"),
      "utf8",
    );
    expect(sql).toContain("'creator_income_enabled', 'false'");
    expect(sql).toContain("ON CONFLICT (key) DO UPDATE");
    expect(sql.toLowerCase()).not.toMatch(/delete|drop table|truncate/);
    expect(sql).not.toContain("creator_earnings SET");
  });
});
