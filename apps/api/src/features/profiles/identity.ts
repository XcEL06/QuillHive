import { z } from "zod";

/**
 * "What best describes you" values. Legacy values stay valid so existing
 * profiles and old API clients keep working; creator/hobbyist/other were
 * added because QuillHive is for everyone, not only professionals.
 * Stored in the free-text users.identity_type column (no DB enum), so no
 * migration is needed and no stored value is lost or remapped.
 */
export const IDENTITY_VALUES = [
  "everyone", "creator", "reader", "writer", "artist", "professional",
  "student", "builder", "hobbyist", "community", "other",
] as const;

export type IdentityValue = (typeof IDENTITY_VALUES)[number];

export const identityTypeSchema = z.enum(IDENTITY_VALUES);
