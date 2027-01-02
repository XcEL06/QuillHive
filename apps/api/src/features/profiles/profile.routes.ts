import { Router } from "express";
import { z } from "zod";
import { identityTypeSchema } from "./identity";
import * as ProfileController from "./profile.controller";
import * as Recovery from "./auth-recovery.controller";
import { preventSpam } from "../../middleware/abuseProtection";
import { validateBody } from "../../middleware/validate";
import { rateLimit } from "../../middleware/rateLimit";
import { requireAuth } from "../../middleware/admin";
import { optionalMediaUrlSchema } from "../uploads/upload.logic";

// Production: 60 login requests / 15 min, 30 registrations / hr.
// Development/preview: 10× headroom (applied inside rateLimit middleware).
const authStrictLimit = rateLimit({ windowMs: 15 * 60_000, max: 30 });
const loginAttemptLimit = rateLimit({ windowMs: 15 * 60_000, max: 60 });
const registerStrictLimit = rateLimit({ windowMs: 60 * 60_000, max: 30 });

export const registerSchema = z.object({
  username: z.string().min(3).max(32).regex(/^[a-zA-Z0-9_]+$/),
  email: z.string().email().max(254),
  password: z.string().min(8).max(128),
  displayName: z.string().min(1).max(120),
  inviteCode: z.string().trim().max(32).optional(),
  ref: z.string().trim().max(80).optional(),
  // Must survive validation: the controller enforces it when Turnstile
  // is configured (previously stripped here, so it never arrived).
  turnstileToken: z.string().max(2048).optional(),
});

const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(128),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(20),
});

const verifyEmailSchema = z.object({
  token: z.string().min(20).max(256),
});

const profileSchema = z.object({
  username: z.string().min(3).max(32).regex(/^[a-zA-Z0-9_]+$/).optional(),
  displayName: z.string().min(1).max(120).optional(),
  dateOfBirth: z.string().refine((value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime())
      && parsed.toISOString().slice(0, 10) === value
      && value >= "1900-01-01"
      && parsed <= new Date(new Date().toISOString().slice(0, 10));
  }, "Enter a valid date of birth between 1900 and today").nullable().optional(),
  bio: z.string().max(1000).nullable().optional(),
  headline: z.string().max(200).nullable().optional(),
  avatarUrl: optionalMediaUrlSchema,
  coverUrl: optionalMediaUrlSchema,
  website: z.string().nullable().optional(),
  location: z.string().max(120).nullable().optional(),
  country: z.string().max(100).nullable().optional(),
  facebook: z.string().nullable().optional(),
  linkedin: z.string().nullable().optional(),
  twitter: z.string().nullable().optional(),
  instagram: z.string().nullable().optional(),
  profileVisibility: z.enum(["public", "followers", "private"]).optional(),
  showEmail: z.boolean().optional(),
  showWebsite: z.boolean().optional(),
  showLocation: z.boolean().optional(),
  identityType: identityTypeSchema.nullable().optional(),
});

const creatorSchema = z.object({
  skills: z.array(z.string().min(1).max(60)).max(20).optional(),
  links: z.array(z.object({ label: z.string().min(1).max(50), url: z.string().min(1).max(500) })).max(10).optional(),
  isAvailableForHire: z.boolean().optional(),
  availableFor: z.array(z.string().max(80)).max(10).optional(),
});

export const authRouter = Router();
authRouter.post("/register", registerStrictLimit, preventSpam("register", { max: 5, windowMs: 10 * 60_000, contentField: "email" }), validateBody(registerSchema), ProfileController.register);
authRouter.post("/signup", registerStrictLimit, preventSpam("register", { max: 5, windowMs: 10 * 60_000, contentField: "email" }), validateBody(registerSchema), ProfileController.register);
authRouter.post("/login", loginAttemptLimit, validateBody(loginSchema), ProfileController.login);
authRouter.post("/login/verify-email-code", authStrictLimit, preventSpam("login-email-code", { max: 5, windowMs: 15 * 60_000, contentField: "challengeId" }), validateBody(z.object({
  challengeId: z.coerce.number().int().positive(),
  code: z.string().regex(/^\d{6}$/),
})), ProfileController.verifyLoginEmailCode);
authRouter.post("/change-password", requireAuth, authStrictLimit, validateBody(z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
})), Recovery.changePassword);
authRouter.post("/logout", authStrictLimit, ProfileController.logout);
authRouter.post("/refresh", rateLimit({ windowMs: 15 * 60_000, max: 120, prefix: "auth-refresh" }), validateBody(refreshSchema), ProfileController.refresh);
authRouter.post("/verify-email", authStrictLimit, preventSpam("verify-email", { max: 10, windowMs: 15 * 60_000, contentField: "token" }), validateBody(verifyEmailSchema), ProfileController.verifyEmail);
authRouter.post("/resend-verification", authStrictLimit, validateBody(z.object({ email: z.string().email().max(254) })), Recovery.resendVerification);
authRouter.post("/forgot-password", authStrictLimit, validateBody(z.object({ email: z.string().email().max(254) })), Recovery.forgotPassword);
authRouter.post("/reset-password", authStrictLimit, validateBody(z.object({ token: z.string().min(20), password: z.string().min(8).max(128) })), Recovery.resetPassword);
const reauthFields = {
  currentPassword: z.string().max(128).optional(),
  totpCode: z.string().max(32).optional(),
  recoveryCode: z.string().max(32).optional(),
};
authRouter.post("/set-password", requireAuth, authStrictLimit, validateBody(z.object({
  newPassword: z.string().min(8).max(128),
  ...reauthFields,
})), Recovery.setPassword);
authRouter.post("/change-email", requireAuth, authStrictLimit, validateBody(z.object({
  newEmail: z.string().email().max(254),
  ...reauthFields,
})), Recovery.requestEmailChange);
authRouter.post("/confirm-email-change", authStrictLimit, validateBody(z.object({
  token: z.string().min(20).max(256),
})), Recovery.confirmEmailChange);
authRouter.post("/me/deactivate", requireAuth, authStrictLimit, validateBody(z.object({
  ...reauthFields,
})), Recovery.deactivateAccount);
// POST (not GET) so the re-authentication proof travels in the body,
// never in a URL that would land in logs/history.
authRouter.post("/me/export", requireAuth, authStrictLimit, validateBody(z.object({
  ...reauthFields,
})), Recovery.exportMyData);
authRouter.delete("/me", validateBody(z.object({
  confirm: z.string(),
  mode: z.enum(["grace", "immediate"]).optional(),
  ...reauthFields,
})), Recovery.deleteMyAccount);
authRouter.get("/me", ProfileController.me);

const currentYear = () => new Date().getFullYear();
const workHistoryBaseSchema = z.object({
  title: z.string().trim().min(1).max(200),
  organization: z.string().trim().min(1).max(200),
  startYear: z.number().int().min(1900).max(2100),
  endYear: z.number().int().min(1900).max(2100).nullable().optional(),
  description: z.string().max(1000).nullable().optional(),
});
const workHistorySchema = workHistoryBaseSchema
  .refine((value) => value.startYear <= currentYear(), {
    message: "Start year cannot be in the future",
  }).refine((value) => value.endYear == null || value.endYear >= value.startYear, {
    message: "End year cannot be before start year",
  }).refine((value) => value.endYear == null || value.endYear <= currentYear(), {
    message: "End year cannot be in the future, leave it blank if you still work here",
  });

const educationBaseSchema = z.object({
  school: z.string().trim().min(1).max(200),
  degree: z.string().trim().min(1).max(200),
  field: z.string().max(200).nullable().optional(),
  startYear: z.number().int().min(1900).max(2100),
  endYear: z.number().int().min(1900).max(2100).nullable().optional(),
  description: z.string().max(1000).nullable().optional(),
});
const educationSchema = educationBaseSchema
  .refine((value) => value.startYear <= currentYear(), {
    message: "Start year cannot be in the future",
  }).refine((value) => value.endYear == null || value.endYear >= value.startYear, {
    message: "End year cannot be before start year",
  }).refine((value) => value.endYear == null || value.endYear <= currentYear() + 10, {
    message: "End year is too far in the future",
  });

export const usersRouter = Router();
usersRouter.get("/", ProfileController.listUsers);
usersRouter.patch("/me", validateBody(z.object({
  username: z.string().min(3).max(32).regex(/^[a-zA-Z0-9_]+$/).optional(),
  displayName: z.string().min(1).max(120).optional(),
  onboardingComplete: z.boolean().optional(),
  onboardingGoals: z.array(z.string().max(60)).max(10).optional(),
  interests: z.array(z.string().max(60)).max(20).optional(),
})), ProfileController.completeOnboarding);
usersRouter.patch("/me/profile", validateBody(profileSchema), ProfileController.updateMyProfile);
usersRouter.patch("/me/settings", validateBody(z.object({
  emailDigestEnabled: z.boolean().optional(),
  hireMeEnabled: z.boolean().optional(),
  sparksRailHidden: z.boolean().optional(),
  textSize: z.enum(["small", "default", "large", "extra-large"]).optional(),
})), ProfileController.updateSettings);
usersRouter.post("/me/verification", validateBody(z.object({ kind: z.enum(["phone", "identity"]) })), ProfileController.requestVerification);
usersRouter.patch("/me/creator", validateBody(creatorSchema), ProfileController.updateMyCreatorProfile);

usersRouter.get("/me/profile-strength", ProfileController.getProfileStrength);

const cvEntrySchema = z.object({ title: z.string().max(200), organization: z.string().max(200),
  startYear: z.number().int().min(1900).max(2100).nullable().optional(),
  endYear: z.number().int().min(1900).max(2100).nullable().optional(),
  bullets: z.array(z.string().max(500)).max(12) });
const cvSchema = z.object({ cv: z.object({
  fullName: z.string().max(120), targetTitle: z.string().max(200), summary: z.string().max(2000),
  phone: z.string().max(40), location: z.string().max(160), website: z.string().max(500), linkedin: z.string().max(500),
  includeEmail: z.boolean(), includePhone: z.boolean(), includeLocation: z.boolean(), includeTrust: z.boolean(),
  skills: z.array(z.string().min(1).max(80)).max(40),
  experience: z.array(cvEntrySchema).max(20), projects: z.array(cvEntrySchema).max(20), education: z.array(cvEntrySchema).max(10),
  certifications: z.array(z.string().max(200)).max(20), languages: z.array(z.string().max(80)).max(20),
}).strict() });
usersRouter.get("/me/cv", requireAuth, rateLimit({ windowMs: 60_000, max: 30, prefix: "cv" }), ProfileController.getMyCvData);
usersRouter.put("/me/cv", requireAuth, rateLimit({ windowMs: 60_000, max: 30, prefix: "cv-save" }), validateBody(cvSchema), ProfileController.saveMyCv);
usersRouter.get("/me/profile-viewers", requireAuth, ProfileController.getProfileViewers);
usersRouter.get("/me/work-history", ProfileController.getMyWorkHistory);
usersRouter.post("/me/work-history", validateBody(workHistorySchema), ProfileController.addWorkHistory);
usersRouter.patch("/me/work-history/:id", validateBody(workHistoryBaseSchema.partial()), ProfileController.updateWorkHistory);
usersRouter.delete("/me/work-history/:id", ProfileController.deleteWorkHistory);

usersRouter.get("/me/education", ProfileController.getMyEducation);
usersRouter.post("/me/education", validateBody(educationSchema), ProfileController.addEducation);
usersRouter.patch("/me/education/:id", validateBody(educationBaseSchema.partial()), ProfileController.updateEducation);
usersRouter.delete("/me/education/:id", ProfileController.deleteEducation);

usersRouter.get("/search", ProfileController.searchUsers);
usersRouter.get("/suggested", requireAuth, ProfileController.getSuggestedUsers);
usersRouter.get("/recommended", ProfileController.getRecommendedUsers);
// Availability discovery is not earnings: not gated by creator_income_enabled.
usersRouter.get("/hireable", ProfileController.getHireableCreators);
usersRouter.get("/featured", ProfileController.getFeaturedUsers);
usersRouter.get("/me/saved", rateLimit({ windowMs: 60_000, max: 60, prefix: "saved-list" }), ProfileController.getMySavedPosts);
usersRouter.get("/:username/portfolio", ProfileController.getUserPortfolio);
usersRouter.get("/:username", ProfileController.getUserByUsername);
usersRouter.get("/:username/creator", ProfileController.getCreatorProfileByUsername);
usersRouter.get("/:username/posts", ProfileController.getUserPosts);
usersRouter.post("/:username/follow", ProfileController.followUser);
usersRouter.delete("/:username/follower", requireAuth, ProfileController.removeFollower);
usersRouter.get("/:username/followers", requireAuth, ProfileController.getFollowers);
usersRouter.get("/:username/following", requireAuth, ProfileController.getFollowing);
