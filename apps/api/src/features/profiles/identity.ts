import { z } from "zod";

/**
 * "What best describes you" values. The 11 legacy values stay first and
 * valid so existing profiles and old API clients keep working; the grouped
 * professions, skills and roles after them mirror the Settings picker.
 * Stored in the free-text users.identity_type column (no DB enum), so no
 * migration is needed and no stored value is lost or remapped.
 * A custom entry is stored as `other:<text>` (trimmed, max 60 chars, no
 * control characters).
 * Keep IDENTITY_VALUES identical to apps/web/src/lib/identity.ts.
 */
export const IDENTITY_VALUES = [
  "everyone", "creator", "reader", "writer", "artist", "professional", "student", "builder", "hobbyist", "community", "other",
  "photographer", "videographer", "musician", "singer",
  "actor", "filmmaker", "graphic-designer", "illustrator",
  "animator", "content-creator", "streamer", "podcaster",
  "journalist", "editor", "copywriter", "poet",
  "novelist", "dancer", "model", "dj",
  "software-developer", "web-developer", "mobile-developer", "data-analyst",
  "data-scientist", "ai-engineer", "cybersecurity-specialist", "it-support-specialist",
  "product-manager", "ui-ux-designer", "devops-engineer", "game-developer",
  "network-engineer", "qa-engineer", "technical-writer",
  "entrepreneur", "marketer", "salesperson", "accountant",
  "banker", "consultant", "project-manager", "human-resources-specialist",
  "real-estate-agent", "trader", "business-owner", "manager",
  "customer-support-specialist", "virtual-assistant", "financial-advisor",
  "doctor", "nurse", "pharmacist", "radiographer",
  "physiotherapist", "dentist", "psychologist", "nutritionist",
  "fitness-coach", "midwife", "surgeon", "medical-laboratory-scientist",
  "counsellor", "veterinarian", "caregiver",
  "teacher", "lecturer", "researcher", "scientist",
  "engineer", "civil-engineer", "mechanical-engineer", "electrical-engineer",
  "architect", "lawyer", "librarian", "tutor",
  "biologist", "chemist", "physicist", "mathematician",
  "translator",
  "electrician", "plumber", "carpenter", "mechanic",
  "tailor", "fashion-designer", "chef", "baker",
  "farmer", "driver", "cleaner", "beautician",
  "barber", "welder", "painter", "hairdresser",
  "makeup-artist", "interior-designer", "retailer", "delivery-rider",
  "civil-servant", "police-officer", "soldier", "firefighter",
  "social-worker", "religious-leader", "ngo-worker", "athlete",
  "coach", "politician", "judge", "volunteer",
  "activist",
  "graduate", "job-seeker", "homemaker", "retiree",
  "freelancer", "remote-worker", "apprentice", "intern",
  "parent",
] as const;

export type IdentityValue = (typeof IDENTITY_VALUES)[number];

/** Any accepted value: a known slug or a custom `other:<text>` entry. */
export type IdentityTypeValue = IdentityValue | `other:${string}`;

export const CUSTOM_IDENTITY_MAX_LENGTH = 60;

export function isCustomIdentityValue(value: string): boolean {
  if (!value.startsWith("other:")) return false;
  const text = value.slice("other:".length);
  return (
    text.length >= 1 &&
    text.length <= CUSTOM_IDENTITY_MAX_LENGTH &&
    text === text.trim() &&
    !/[\u0000-\u001F\u007F]/.test(text)
  );
}

export const identityTypeSchema = z.union([
  z.enum(IDENTITY_VALUES),
  z.string().refine(isCustomIdentityValue, {
    message: "Custom identity must be other:<text> with 1 to 60 trimmed characters",
  }),
]);
