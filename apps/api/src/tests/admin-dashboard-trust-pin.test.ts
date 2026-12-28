import { describe, expect, it } from "vitest";
import { canModerateTarget } from "../features/admin/admin.logic";
import {
  countryShare,
  parseDashboardRange,
  parseGranularity,
  percentChange,
  signupsCsv,
} from "../features/admin/dashboard.logic";
import { isTrustPinnedAccount } from "../features/trust/trust.service";
import { normalizeCountryCode } from "../features/security/locationIntegrity";

describe("admin trust pin (owner score never goes down)", () => {
  it("pins super_admin and official accounts only", () => {
    expect(isTrustPinnedAccount({ role: "super_admin", isOfficialAccount: false })).toBe(true);
    expect(isTrustPinnedAccount({ role: "user", isOfficialAccount: true })).toBe(true);
    // Plain admins/moderators earn trust normally.
    expect(isTrustPinnedAccount({ role: "admin", isOfficialAccount: false })).toBe(false);
    expect(isTrustPinnedAccount({ role: "moderator", isOfficialAccount: false })).toBe(false);
    expect(isTrustPinnedAccount({ role: "user", isOfficialAccount: false })).toBe(false);
    expect(isTrustPinnedAccount(null)).toBe(false);
    expect(isTrustPinnedAccount(undefined)).toBe(false);
  });

  it("blocks strikes/warns/bans against super_admin and official accounts from everyone", () => {
    for (const actor of ["moderator", "admin", "super_admin"]) {
      expect(canModerateTarget(actor, "super_admin")).toBe(false);
      expect(canModerateTarget(actor, "user", true)).toBe(false);
      expect(canModerateTarget(actor, "admin", true)).toBe(false);
    }
    expect(canModerateTarget("super_admin", "admin", false)).toBe(true);
    expect(canModerateTarget("moderator", "user", false)).toBe(true);
  });
});

describe("signup country capture", () => {
  it("normalizes edge geo headers and rejects unknown/Tor/garbage", () => {
    expect(normalizeCountryCode("ng")).toBe("NG");
    expect(normalizeCountryCode(" GB ")).toBe("GB");
    expect(normalizeCountryCode("XX")).toBeNull();
    expect(normalizeCountryCode("T1")).toBeNull();
    expect(normalizeCountryCode("Nigeria")).toBeNull();
    expect(normalizeCountryCode("")).toBeNull();
    expect(normalizeCountryCode(null)).toBeNull();
    expect(normalizeCountryCode(undefined)).toBeNull();
  });
});

describe("dashboard helpers", () => {
  it("parses ranges and granularity with sane guards", () => {
    expect(parseDashboardRange("7")).toBe(7);
    expect(parseDashboardRange(365)).toBe(365);
    expect(parseDashboardRange("999")).toBe(30);
    expect(parseDashboardRange(undefined)).toBe(30);
    expect(parseGranularity("day", 365)).toBe("week");
    expect(parseGranularity("month", 7)).toBe("day");
    expect(parseGranularity("month", 365)).toBe("month");
    expect(parseGranularity(undefined, 30)).toBe("day");
    expect(parseGranularity(undefined, 365)).toBe("week");
  });

  it("percent change needs a baseline", () => {
    expect(percentChange(150, 100)).toBe(50);
    expect(percentChange(50, 100)).toBe(-50);
    expect(percentChange(10, 0)).toBeNull();
  });

  it("country share and aggregate CSV contain counts only", () => {
    const rows = countryShare([
      { country: "NG", signups: 30 },
      { country: null, signups: 10 },
    ]);
    expect(rows[0].sharePercent).toBe(75);
    expect(rows[1].sharePercent).toBe(25);
    const csv = signupsCsv([{ bucket: "2026-12-28", country: "NG", signups: 3 }, { bucket: "2026-12-28", country: null, signups: 1 }]);
    expect(csv).toBe("bucket,country,signups\n2026-12-28,NG,3\n2026-12-28,Unknown,1\n");
    expect(csv).not.toContain("@");
  });
});
