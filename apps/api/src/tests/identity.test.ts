import { describe, expect, it } from "vitest";
import {
  IDENTITY_VALUES,
  identityTypeSchema,
  isCustomIdentityValue,
} from "../features/profiles/identity";

const LEGACY = [
  "everyone", "creator", "reader", "writer", "artist", "professional",
  "student", "builder", "hobbyist", "community", "other",
];

describe("identity values (What best describes you)", () => {
  it("keeps the 11 legacy values first and valid (no data loss / old clients)", () => {
    expect(IDENTITY_VALUES.slice(0, 11)).toEqual(LEGACY);
    for (const value of LEGACY) {
      expect(identityTypeSchema.safeParse(value).success).toBe(true);
    }
  });

  it("accepts the comprehensive grouped professions, skills and roles", () => {
    expect(IDENTITY_VALUES.length).toBeGreaterThanOrEqual(130);
    expect(new Set(IDENTITY_VALUES).size).toBe(IDENTITY_VALUES.length);
    for (const value of [
      "photographer", "videographer", "content-creator", "software-developer",
      "data-scientist", "ai-engineer", "ui-ux-designer", "entrepreneur",
      "accountant", "doctor", "nurse", "radiographer", "teacher", "lawyer",
      "electrician", "fashion-designer", "chef", "farmer", "civil-servant",
      "athlete", "graduate", "job-seeker", "freelancer", "remote-worker",
    ]) {
      expect(IDENTITY_VALUES).toContain(value);
      expect(identityTypeSchema.safeParse(value).success).toBe(true);
    }
    // Every listed value parses.
    for (const value of IDENTITY_VALUES) {
      expect(identityTypeSchema.safeParse(value).success).toBe(true);
    }
  });

  it("accepts a custom other:<text> value up to 60 trimmed characters", () => {
    expect(identityTypeSchema.safeParse("other:Beekeeper").success).toBe(true);
    expect(identityTypeSchema.safeParse("other:Deep sea welder").success).toBe(true);
    expect(identityTypeSchema.safeParse(`other:${"a".repeat(60)}`).success).toBe(true);
    expect(isCustomIdentityValue("other:Beekeeper")).toBe(true);
    expect(isCustomIdentityValue("nurse")).toBe(false);
  });

  it("rejects unknown, empty, untrimmed, over-long and control-char values", () => {
    for (const value of [
      "influencer",
      "",
      "other:",
      "other:   ",
      "other: Beekeeper",
      "other:Beekeeper ",
      `other:${"a".repeat(61)}`,
      "other:Bee\u0007keeper",
      "other:Bee\nkeeper",
      "Other:Beekeeper",
    ]) {
      expect(identityTypeSchema.safeParse(value).success, value).toBe(false);
    }
  });
});
