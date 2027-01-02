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
  boost_enabled: true,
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

  it("blocks new earnings actions while off, but keeps own balance/requests readable", () => {
    const payments = read("src/features/payments/payment.routes.ts");
    expect(payments).toContain('paymentRouter.post("/service/initiate", requireCreatorIncomeEnabled');
    // Reading an existing balance/requests is not a new earnings action:
    // switching earnings off must not hide money already earned.
    expect(payments).toContain('paymentRouter.get("/earnings/balance", requireAuth');
    expect(payments).not.toContain('paymentRouter.get("/earnings/balance", requireCreatorIncomeEnabled');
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
    expect(payments).toContain('paymentRouter.get("/earnings/withdrawals/admin", requirePermission("manage_payments")');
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

  it("migration 0059 and 0088 force creator earnings off without touching earnings data", () => {
    const sql = readFileSync(
      join(process.cwd(), "../../packages/utils/db/drizzle/0059_creator_earnings_default_off.sql"),
      "utf8",
    );
    expect(sql).toContain("'creator_income_enabled', 'false'");
    expect(sql).toContain("ON CONFLICT (key) DO UPDATE");
    expect(sql.toLowerCase()).not.toMatch(/delete|drop table|truncate/);
    expect(sql).not.toContain("creator_earnings SET");
    const sql0088 = readFileSync(
      join(process.cwd(), "../../packages/utils/db/drizzle/0088_workspace_earnings_off.sql"),
      "utf8",
    );
    expect(sql0088).toContain("'creator_income_enabled', 'false'");
    expect(sql0088).toContain("ON CONFLICT (key) DO UPDATE");
    expect(sql0088.toLowerCase()).not.toMatch(/delete|drop table|truncate/);
    expect(sql0088).not.toContain("creator_earnings SET");
  });
});

describe("flag wiring: every flag is enforced on the server", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
  // One server enforcement point per flag. If a flag is added without
  // wiring, this map is missing a key and the completeness test fails.
  const WIRING: Record<string, [string, string]> = {
    registration_open: ["src/features/profiles/profile.controller.ts", 'isFeatureEnabled("registration_open")'],
    maintenance_mode: ["src/app.ts", "app.use(maintenanceModeGate)"],
    post_creation_enabled: ["src/features/posts/post.controller.ts", 'isFeatureEnabled("post_creation_enabled")'],
    quick_posts_enabled: ["src/features/posts/post.controller.ts", 'isFeatureEnabled("quick_posts_enabled")'],
    ai_tools_enabled: ["src/routes/ai.ts", 'isFeatureEnabled("ai_tools_enabled")'],
    polls_enabled: ["src/routes/index.ts", 'requireFeatureFlag("polls_enabled")'],
    motion_enabled: ["src/features/uploads/upload.routes.ts", 'isFeatureEnabled("motion_enabled")'],
    chains_enabled: ["src/routes/index.ts", 'requireFeatureFlag("chains_enabled")'],
    series_enabled: ["src/routes/index.ts", 'requireFeatureFlag("series_enabled")'],
    highlights_enabled: ["src/routes/index.ts", 'requireFeatureFlag("highlights_enabled")'],
    // Gallery flag gates the Gallery surface + gallery uploads; portfolio
    // items are core profile data, decoupled from the flag.
    gallery_enabled: ["src/features/uploads/upload.routes.ts", 'isFeatureEnabled("gallery_enabled")'],
    embed_enabled: ["src/routes/index.ts", 'requireFeatureFlag("embed_enabled")'],
    creator_income_enabled: ["src/middleware/creatorIncome.ts", 'isFeatureEnabled("creator_income_enabled")'],
    magic_link_enabled: ["src/routes/index.ts", 'requireFeatureFlag("magic_link_enabled")'],
    google_oauth_enabled: ["src/features/auth/oauth.routes.ts", "providerFlag"],
    github_oauth_enabled: ["src/features/auth/oauth.routes.ts", "providerFlag"],
    passkey_enabled: ["src/routes/index.ts", 'requireFeatureFlag("passkey_enabled")'],
    referral_rewards_enabled: ["src/features/invites/invites.routes.ts", 'isFeatureEnabled("referral_rewards_enabled")'],
    referral_program_enabled: ["src/features/invites/invites.routes.ts", 'isFeatureEnabled("referral_program_enabled")'],
    quillhive_coins_enabled: ["src/features/rewards/rewards.routes.ts", 'isFeatureEnabled("quillhive_coins_enabled")'],
    identity_verification_enabled: ["src/features/profiles/profile.controller.ts", '"identity_verification_enabled"'],
    phone_verification_enabled: ["src/features/profiles/profile.controller.ts", '"phone_verification_enabled"'],
    ads_enabled: ["src/features/ads/ad.routes.ts", 'requireFeatureFlag("ads_enabled")'],
    boost_enabled: ["src/features/boost/boost.routes.ts", 'requireFeatureFlag("boost_enabled")'],
    profile_cv_enabled: ["src/features/profiles/profile.controller.ts", 'isFeatureEnabled("profile_cv_enabled")'],
    profile_cv_premium_only: ["src/features/profiles/profile.controller.ts", 'isFeatureEnabled("profile_cv_premium_only")'],
  };

  it("covers every flag key exactly", () => {
    expect(Object.keys(WIRING).sort()).toEqual([...FEATURE_FLAG_KEYS].sort());
  });

  it.each(Object.entries(WIRING))("%s is checked server-side", (_key, [file, snippet]) => {
    expect(read(file), file).toContain(snippet);
  });

  it("boost checkout and admin grant are gated; fulfilment is not", () => {
    const boost = read("src/features/boost/boost.routes.ts");
    expect(boost).toContain('boostRouter.post("/init-payment", requireBoostEnabled');
    expect(boost).toContain('boostRouter.post("/stripe/init-payment", requireBoostEnabled');
    expect(boost).not.toContain('boostRouter.post("/webhook", requireBoostEnabled');
    expect(boost).not.toContain('boostRouter.get("/verify-payment", requireBoostEnabled');
    expect(read("src/routes/admin.ts")).toContain('isFeatureEnabled("boost_enabled")');
    expect(DEFAULT_FEATURE_FLAGS.boost_enabled).toBe(true);
  });

  it("ad admin route is registered once and refund mark-paid is audited", () => {
    const ads = read("src/features/ads/ad.routes.ts");
    expect(ads.match(/adsRouter\.get\("\/admin"/g)).toHaveLength(1);
    expect(ads).toContain('action: "ad_refund_paid"');
    expect(ads).toContain('requirePermission("manage_ads")');
  });

  it("money and monitoring routes use the permission matrix", () => {
    expect(read("src/features/boost/boost.routes.ts")).toContain('requirePermission("manage_boosts")');
    expect(read("src/features/payments/payment.routes.ts")).toContain('requirePermission("manage_payments")');
    const monitoring = read("src/features/admin/monitoring.routes.ts");
    expect(monitoring).toContain('requirePermission("view_security_alerts")');
    expect(monitoring).toContain('monitoringRouter.post("/clear", requireSuperAdmin');
    expect(read("src/features/admin/retention.routes.ts")).toContain('requirePermission("view_analytics")');
  });

  it("official-post mutations are super-admin only", () => {
    const official = read("src/features/official/officialPosts.routes.ts");
    for (const route of [
      'officialPostsRouter.post("/official-posts", requireSuperAdmin',
      'officialPostsRouter.patch("/official-posts/:id", requireSuperAdmin',
      'officialPostsRouter.delete("/official-posts/:id", requireSuperAdmin',
      'officialPostsRouter.post("/official-posts/:id/publish", requireSuperAdmin',
    ]) {
      expect(official).toContain(route);
    }
  });

  it("master sensitive reads are audit-logged before disclosure", () => {
    const master = read("src/features/admin/master.routes.ts");
    expect(master).toContain('action: "master_sensitive_read"');
    for (const surface of ["users_search", "user_detail", "group_detail", "conversations_list"]) {
      expect(master).toContain(`"${surface}"`);
    }
  });

  it("ban is explicit with a reason, never a toggle", () => {
    const admin = read("src/routes/admin.ts");
    expect(admin).toContain('action !== "ban" && action !== "unban"');
    expect(admin).toContain("Provide a ban reason between 10 and 1000 characters");
    expect(admin).not.toContain("const newBanned = !target.isBanned");
  });
});
