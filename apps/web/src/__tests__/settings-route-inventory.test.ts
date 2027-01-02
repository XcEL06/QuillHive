import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const readApi = (rel: string) => readFileSync(join(process.cwd(), "..", "api", rel), "utf8");

const settings = read("src/pages/settings/Settings.tsx");
const sessions = read("src/components/settings/SessionsCard.tsx");
const webhooks = read("src/components/settings/WebhooksSection.tsx");
const settingsSurface = [settings, sessions, webhooks].join("\n");

/**
 * Every API call the Settings surface makes, with the method it uses.
 * The test below fails if Settings calls something not listed here, and
 * fails if a listed call has no matching route definition in the API,
 * i.e. a dead Settings button cannot ship unnoticed.
 */
const INVENTORY: Array<[string, string]> = [
  // Profile / account / creator tools
  ["PATCH", "/api/users/me/profile"],
  ["PATCH", "/api/users/me/settings"],
  ["POST", "/api/auth/resend-verification"],
  ["POST", "/api/auth/change-email"],
  ["GET", "/api/users/me/work-history"],
  ["POST", "/api/users/me/work-history"],
  ["PATCH", "/api/users/me/work-history/:param"],
  ["DELETE", "/api/users/me/work-history/:param"],
  ["GET", "/api/users/me/education"],
  ["POST", "/api/users/me/education"],
  ["PATCH", "/api/users/me/education/:param"],
  ["DELETE", "/api/users/me/education/:param"],
  // Connected accounts
  ["GET", "/api/auth/oauth/accounts"],
  ["POST", "/api/auth/oauth/:param/link-start"],
  ["DELETE", "/api/auth/oauth/:param"],
  // Security: password, 2FA, passkeys, sessions
  ["POST", "/api/auth/change-password"],
  ["POST", "/api/auth/set-password"],
  ["GET", "/api/auth/2fa/status"],
  ["POST", "/api/auth/2fa/setup"],
  ["POST", "/api/auth/2fa/enable"],
  ["POST", "/api/auth/2fa/disable"],
  ["POST", "/api/auth/2fa/recovery-codes"],
  ["GET", "/api/auth/passkey"],
  ["POST", "/api/auth/passkey/registration-options"],
  ["POST", "/api/auth/passkey/register"],
  ["DELETE", "/api/auth/passkey/:param"],
  ["GET", "/api/auth/sessions"],
  ["GET", "/api/auth/login-activity"],
  ["DELETE", "/api/auth/sessions/:param"],
  ["POST", "/api/auth/sessions/logout-all"],
  ["POST", "/api/auth/sessions/logout-others"],
  // Privacy / blocked / muted / warnings
  ["GET", "/api/users/me/privacy"],
  ["PATCH", "/api/users/me/privacy"],
  ["GET", "/api/trust/me"],
  ["GET", "/api/blocks"],
  ["DELETE", "/api/blocks/:param"],
  ["GET", "/api/blocks/muted"],
  ["DELETE", "/api/blocks/mute/:param"],
  ["GET", "/api/strikes/me"],
  ["POST", "/api/strikes/:param/acknowledge"],
  // Notifications
  ["GET", "/api/notifications/preferences"],
  ["PATCH", "/api/notifications/preferences"],
  ["POST", "/api/notifications/preferences/reset"],
  ["PATCH", "/api/notifications/quiet-hours"],
  // Invites / billing / API keys / webhooks / data
  ["GET", "/api/rewards/mine"],
  ["GET", "/api/boost/my"],
  ["GET", "/api/payments/earnings/balance"],
  ["POST", "/api/payments/earnings/withdraw"],
  ["GET", "/api/me/api-keys"],
  ["POST", "/api/me/api-keys"],
  ["DELETE", "/api/me/api-keys/:param"],
  ["GET", "/api/me/webhooks"],
  ["POST", "/api/me/webhooks"],
  ["PATCH", "/api/me/webhooks/:param"],
  ["DELETE", "/api/me/webhooks/:param"],
  ["POST", "/api/me/webhooks/:param/test"],
  ["POST", "/api/me/webhooks/:param/rotate-secret"],
  ["GET", "/api/me/webhooks/:param/deliveries"],
  ["POST", "/api/auth/me/export"],
  ["POST", "/api/auth/me/deactivate"],
  ["DELETE", "/api/auth/me"],
];

function normalize(path: string): string {
  return path.replace(/\$\{[^}]+\}/g, ":param");
}

/** Extract "METHOD /path" for every literal apiFetch call in a source. */
function extractCalls(source: string): Set<string> {
  const calls = new Set<string>();
  const pattern = /apiFetch\((?:apiUrl\()?['"`]([^'"`]+)['"`]\)?/g;
  const matches = [...source.matchAll(pattern)];
  matches.forEach((match, index) => {
    const path = normalize(match[1]);
    if (!path.startsWith("/api/")) return;
    // Method (if any) sits in this call's options, before the next call.
    const start = (match.index ?? 0) + match[0].length;
    const end = matches[index + 1]?.index ?? source.length;
    const options = source.slice(start, Math.min(end, start + 500));
    const method = options.match(/method:\s*'(\w+)'/)?.[1] ?? "GET";
    calls.add(`${method} ${path}`);
  });
  // Work/education create-vs-edit share one call site with a dynamic URL.
  if (source.includes("workDialog.editing ? `/api/users/me/work-history/${workDialog.editing.id}`")) {
    calls.add("POST /api/users/me/work-history");
    calls.add("PATCH /api/users/me/work-history/:param");
  }
  if (source.includes("eduDialog.editing ? `/api/users/me/education/${eduDialog.editing.id}`")) {
    calls.add("POST /api/users/me/education");
    calls.add("PATCH /api/users/me/education/:param");
  }
  return calls;
}

describe("settings route inventory", () => {
  it("every Settings API call is inventoried, and every inventory entry is used", () => {
    const calls = extractCalls(settingsSurface);
    const inventory = new Set(INVENTORY.map(([method, path]) => `${method} ${path}`));
    expect([...calls].filter((call) => !inventory.has(call))).toEqual([]);
    expect([...inventory].filter((call) => !calls.has(call))).toEqual([]);
  });

  it("every inventoried call has a real API route definition", () => {
    const apiSources: Record<string, string> = {
      profile: readApi("src/features/profiles/profile.routes.ts"),
      privacy: readApi("src/features/profiles/privacy.routes.ts"),
      twofa: readApi("src/features/twofa/twofa.routes.ts"),
      passkey: readApi("src/features/auth/passkey.routes.ts"),
      oauth: readApi("src/features/auth/oauth.routes.ts"),
      blocks: readApi("src/features/safety/blocks.routes.ts"),
      strikes: readApi("src/features/strikes/strikes.routes.ts"),
      boost: readApi("src/features/boost/boost.routes.ts"),
      payments: readApi("src/features/payments/payment.routes.ts"),
      notifPrefs: readApi("src/features/notifications/notificationPrefs.routes.ts"),
      publicApi: readApi("src/features/distribution/publicApi.routes.ts"),
      webhooks: readApi("src/features/distribution/webhooks.routes.ts"),
      trust: readApi("src/features/trust/trust.routes.ts"),
      rewards: readApi("src/features/rewards/rewards.routes.ts"),
      index: readApi("src/routes/index.ts"),
    };
    const has = (source: string, method: string, route: string) =>
      apiSources[source].includes(`.${method.toLowerCase()}("${route}"`)
      || apiSources[source].includes(`.${method.toLowerCase()}(\n    "${route}"`)
      || apiSources[source].includes(`.${method.toLowerCase()}(\n  "${route}"`);

    // [inventory call, api source, route pattern as defined in that router]
    const definitions: Array<[string, string, string]> = [
      ["PATCH /api/users/me/profile", "profile", "/me/profile"],
      ["PATCH /api/users/me/settings", "profile", "/me/settings"],
      ["POST /api/auth/resend-verification", "profile", "/resend-verification"],
      ["POST /api/auth/change-email", "profile", "/change-email"],
      ["GET /api/users/me/work-history", "profile", "/me/work-history"],
      ["POST /api/users/me/work-history", "profile", "/me/work-history"],
      ["PATCH /api/users/me/work-history/:param", "profile", "/me/work-history/:id"],
      ["DELETE /api/users/me/work-history/:param", "profile", "/me/work-history/:id"],
      ["GET /api/users/me/education", "profile", "/me/education"],
      ["POST /api/users/me/education", "profile", "/me/education"],
      ["PATCH /api/users/me/education/:param", "profile", "/me/education/:id"],
      ["DELETE /api/users/me/education/:param", "profile", "/me/education/:id"],
      ["GET /api/auth/oauth/accounts", "oauth", "/accounts"],
      ["POST /api/auth/oauth/:param/link-start", "oauth", "/:provider/link-start"],
      ["DELETE /api/auth/oauth/:param", "oauth", "/:provider"],
      ["POST /api/auth/change-password", "profile", "/change-password"],
      ["POST /api/auth/set-password", "profile", "/set-password"],
      ["GET /api/auth/2fa/status", "twofa", "/status"],
      ["POST /api/auth/2fa/setup", "twofa", "/setup"],
      ["POST /api/auth/2fa/enable", "twofa", "/enable"],
      ["POST /api/auth/2fa/disable", "twofa", "/disable"],
      ["POST /api/auth/2fa/recovery-codes", "twofa", "/recovery-codes"],
      ["GET /api/auth/passkey", "passkey", "/"],
      ["POST /api/auth/passkey/registration-options", "passkey", "/registration-options"],
      ["POST /api/auth/passkey/register", "passkey", "/register"],
      ["DELETE /api/auth/passkey/:param", "passkey", "/:id"],
      ["GET /api/auth/sessions", "index", "/auth/sessions"],
      ["GET /api/auth/login-activity", "index", "/auth/login-activity"],
      ["DELETE /api/auth/sessions/:param", "index", "/auth/sessions/:id"],
      ["POST /api/auth/sessions/logout-all", "index", "/auth/sessions/logout-all"],
      ["POST /api/auth/sessions/logout-others", "index", "/auth/sessions/logout-others"],
      ["GET /api/users/me/privacy", "privacy", "/"],
      ["PATCH /api/users/me/privacy", "privacy", "/"],
      ["GET /api/trust/me", "trust", "/me"],
      ["GET /api/blocks", "blocks", "/"],
      ["DELETE /api/blocks/:param", "blocks", "/:userId"],
      ["GET /api/blocks/muted", "blocks", "/muted"],
      ["DELETE /api/blocks/mute/:param", "blocks", "/mute/:userId"],
      ["GET /api/strikes/me", "strikes", "/me"],
      ["POST /api/strikes/:param/acknowledge", "strikes", "/:id/acknowledge"],
      ["GET /api/notifications/preferences", "notifPrefs", "/preferences"],
      ["PATCH /api/notifications/preferences", "notifPrefs", "/preferences"],
      ["POST /api/notifications/preferences/reset", "notifPrefs", "/preferences/reset"],
      ["PATCH /api/notifications/quiet-hours", "notifPrefs", "/quiet-hours"],
      ["GET /api/rewards/mine", "rewards", "/mine"],
      ["GET /api/boost/my", "boost", "/my"],
      ["GET /api/payments/earnings/balance", "payments", "/earnings/balance"],
      ["POST /api/payments/earnings/withdraw", "payments", "/earnings/withdraw"],
      ["GET /api/me/api-keys", "publicApi", "/"],
      ["POST /api/me/api-keys", "publicApi", "/"],
      ["DELETE /api/me/api-keys/:param", "publicApi", "/:id"],
      ["GET /api/me/webhooks", "webhooks", "/"],
      ["POST /api/me/webhooks", "webhooks", "/"],
      ["PATCH /api/me/webhooks/:param", "webhooks", "/:id"],
      ["DELETE /api/me/webhooks/:param", "webhooks", "/:id"],
      ["POST /api/me/webhooks/:param/test", "webhooks", "/:id/test"],
      ["POST /api/me/webhooks/:param/rotate-secret", "webhooks", "/:id/rotate-secret"],
      ["GET /api/me/webhooks/:param/deliveries", "webhooks", "/:id/deliveries"],
      ["POST /api/auth/me/export", "profile", "/me/export"],
      ["POST /api/auth/me/deactivate", "profile", "/me/deactivate"],
      ["DELETE /api/auth/me", "profile", "/me"],
    ];
    // Inventory and definitions cover exactly the same calls.
    expect(definitions.map(([call]) => call).sort())
      .toEqual(INVENTORY.map(([method, path]) => `${method} ${path}`).sort());
    for (const [call, source, route] of definitions) {
      const method = call.split(" ")[0];
      expect(has(source, method, route), `${call} -> ${source} ${route}`).toBe(true);
    }
    // Mounts: each router is actually mounted at the inventoried prefix.
    for (const mount of [
      'router.use("/auth", authRouter)',
      'router.use("/users", usersRouter)',
      'router.use("/users/me/privacy", privacyRouter)',
      'router.use("/auth/2fa", twofaRouter)',
      'router.use("/auth/passkey", requireFeatureFlag("passkey_enabled"), passkeyRouter)',
      'router.use("/auth/oauth", oauthRouter)',
      'router.use("/blocks", blocksRouter)',
      'router.use("/strikes", strikesRouter)',
      'router.use("/trust", trustRouter)',
      'router.use("/notifications", notificationPrefsRouter)',
      'router.use("/rewards", rewardsRouter)',
      'router.use("/boost", boostRouter)',
      'router.use("/payments", paymentRouter)',
      'router.use("/me/api-keys", apiKeysAdminRouter)',
      'router.use("/me/webhooks", webhooksRouter)',
    ]) {
      expect(apiSources.index, mount).toContain(mount);
    }
  });

  it("helper-backed Settings actions resolve to real routes too", () => {
    // Language save (i18n), push opt-in, avatar/cover upload.
    expect(read("src/lib/i18n.ts")).toContain("apiFetch('/api/user/language'");
    expect(readApi("src/features/languages/languages.routes.ts")).toContain('.put("/language"');
    expect(readApi("src/routes/index.ts")).toContain('router.use("/user", userLanguageRouter)');
    expect(read("src/hooks/usePushNotifications.ts")).toContain("/api/push/vapid-public-key");
    expect(readApi("src/features/notifications/push.routes.ts")).toContain('.get("/vapid-public-key"');
    expect(settings).toContain("uploadFile(file, 'profile')");
    expect(read("src/lib/uploadFile.ts")).toContain("/api/upload");
    expect(readApi("src/features/uploads/upload.routes.ts")).toContain('.post("/",');
  });

  it("every section id has a nav row, a group, and a rendered detail (no blank sections)", () => {
    const sectionIds = settings.match(/const SECTION_IDS: Section\[\] = \[([^\]]+)\]/)?.[1]
      .match(/'(\w+)'/g)?.map((id) => id.replace(/'/g, "")) ?? [];
    expect(sectionIds.length).toBeGreaterThan(15);
    for (const id of sectionIds) {
      expect(settings, `detail for ${id}`).toContain(`activeSection === '${id}'`);
      expect(settings, `nav/group for ${id}`).toContain(`'${id}'`);
    }
    // Non-super-admins deep-linking to #apiKeys get an explanation, not a blank pane.
    expect(settings).toContain("activeSection === 'apiKeys' && user?.role !== 'super_admin'");
    expect(settings).toContain("API keys are currently managed by the QuillHive team only");
    // In-page links from Settings resolve to real app routes.
    const app = read("src/App.tsx");
    expect(app).toContain('path="/support"');
    expect(app).toContain('path="/login"');
    expect(app).toContain('path="/settings"');
    expect(app).toContain('to="/settings#invites"');
  });

  it("load failures across Settings offer a human error and a retry", () => {
    for (const label of [
      "Could not load your referral link and rewards. Please try again.",
      "Notification choices are unavailable right now.",
      "No connected-account providers are available right now.",
      "Quiet hours start and end cannot be the same time.",
    ]) {
      expect(settingsSurface).toContain(label);
    }
    expect((settingsSurface.match(/Try again/g) ?? []).length).toBeGreaterThanOrEqual(12);
    // No bare status-code errors left on the Settings surface.
    expect(settingsSurface).not.toMatch(/Could not load [^']*\(\$\{/);
    expect(settingsSurface).not.toContain("throw new Error('Failed')");
  });
});

describe("referral surfaces", () => {
  it("Settings invites shows unique link, counts, caps and per-referral status", () => {
    for (const text of [
      "Your personal referral link",
      "unique to you",
      "Joined via you",
      "Rewarded today",
      "Next milestone",
      "REFERRAL_STATUS_LABELS",
      "flagged for admin review",
      "copyTextToClipboard",
      "navigator.share",
    ]) {
      expect(settings).toContain(text);
    }
  });

  it("profile has no referral card; Invite Friends lives in Settings only", () => {
    const profile = read("src/pages/profile/Profile.tsx");
    expect(profile).not.toContain("ReferralCard");
    expect(profile).not.toContain("profile-referral-card");
    // Settings keeps the full Invite Friends surface.
    expect(settings).toContain("activeSection === 'invites'");
    expect(settings).toContain("/api/rewards/mine");
  });

  it("admin referrals shows program/reward state, flagged attempts and retry", () => {
    const admin = read("src/pages/admin/components/AdminReferrals.tsx");
    for (const text of [
      "Program enabled",
      "Flagged self / same-network attempts",
      "Recent referral attributions",
      "flagged_self",
      "Try again",
    ]) {
      expect(admin).toContain(text);
    }
  });
});
