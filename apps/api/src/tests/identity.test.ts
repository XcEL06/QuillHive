import { describe, expect, it } from "vitest";
import { IDENTITY_VALUES, identityTypeSchema } from "../features/profiles/identity";

describe("identity values (What best describes you)", () => {
  it("accepts the new broad options", () => {
    for (const value of ["creator", "student", "professional", "hobbyist", "other"]) {
      expect(identityTypeSchema.safeParse(value).success).toBe(true);
    }
  });

  it("keeps every legacy stored value valid (no data loss / old clients)", () => {
    for (const value of ["everyone", "reader", "writer", "artist", "professional", "student", "builder", "community"]) {
      expect(IDENTITY_VALUES).toContain(value);
      expect(identityTypeSchema.safeParse(value).success).toBe(true);
    }
  });

  it("rejects unknown values", () => {
    expect(identityTypeSchema.safeParse("influencer").success).toBe(false);
    expect(identityTypeSchema.safeParse("").success).toBe(false);
  });
});
