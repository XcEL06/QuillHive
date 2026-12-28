import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  maxUploadBytes,
  normalizeCategory,
  parsePostAttachments,
  sparkMediaUrl,
  uploadGate,
  validateSparkAttachments,
  validateUpload,
  SPARK_VIDEO_MAX_BYTES,
} from "../features/uploads/upload.logic";
import {
  canAddChainLink,
  canInviteToChain,
  canViewChain,
  CHAIN_INVITE_LIMIT,
} from "../features/chains/chains.logic";
import { seriesCoverImageSchema } from "../features/series/series.logic";
import { DEFAULT_FEATURE_FLAGS } from "../lib/featureFlags";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const MB = 1024 * 1024;

describe("flag defaults (slice B surfaces off by default, earnings off)", () => {
  it("motion/gallery/series/chains and creator income default off", () => {
    expect(DEFAULT_FEATURE_FLAGS.motion_enabled).toBe(false);
    expect(DEFAULT_FEATURE_FLAGS.gallery_enabled).toBe(false);
    expect(DEFAULT_FEATURE_FLAGS.series_enabled).toBe(false);
    expect(DEFAULT_FEATURE_FLAGS.chains_enabled).toBe(false);
    expect(DEFAULT_FEATURE_FLAGS.creator_income_enabled).toBe(false);
  });
});

describe("Spark video category is separate from Motion", () => {
  it("spark/motion are real upload categories", () => {
    expect(normalizeCategory("spark")).toBe("spark");
    expect(normalizeCategory("motion")).toBe("motion");
  });

  it("spark video caps at 25MB while motion video keeps 50MB", () => {
    expect(maxUploadBytes("video/mp4", "spark")).toBe(25 * MB);
    expect(maxUploadBytes("video/mp4", "motion")).toBe(50 * MB);
    expect(validateUpload({ mimeType: "video/mp4", byteLength: 26 * MB, category: "spark" }).ok).toBe(false);
    expect(validateUpload({ mimeType: "video/mp4", byteLength: 25 * MB, category: "spark" }).ok).toBe(true);
    expect(validateUpload({ mimeType: "video/mp4", byteLength: 26 * MB, category: "motion" }).ok).toBe(true);
  });

  it("spark uploads follow quick_posts, not motion (both flag states)", () => {
    const base = { category: "spark", mimeType: "video/mp4", role: "user" };
    // Motion OFF + Sparks ON: allowed for a regular member.
    expect(uploadGate({ ...base, motionEnabled: false, quickPostsEnabled: true, galleryEnabled: false }).ok).toBe(true);
    // Sparks OFF: blocked even if Motion is on.
    const off = uploadGate({ ...base, motionEnabled: true, quickPostsEnabled: false, galleryEnabled: false });
    expect(off.ok).toBe(false);
    if (!off.ok) expect(off.feature).toBe("quick_posts_enabled");
  });

  it("motion/public video requires motion flag AND admin (both states)", () => {
    for (const category of ["motion", "post", "general"]) {
      const base = { category, mimeType: "video/mp4", quickPostsEnabled: true, galleryEnabled: true };
      // Flag off: even an admin is blocked.
      expect(uploadGate({ ...base, role: "admin", motionEnabled: false }).ok).toBe(false);
      // Flag on + regular member: blocked (Studio is admin-only).
      expect(uploadGate({ ...base, role: "user", motionEnabled: true }).ok).toBe(false);
      expect(uploadGate({ ...base, role: "moderator", motionEnabled: true }).ok).toBe(false);
      // Flag on + admin/super_admin: allowed.
      expect(uploadGate({ ...base, role: "admin", motionEnabled: true }).ok).toBe(true);
      expect(uploadGate({ ...base, role: "super_admin", motionEnabled: true }).ok).toBe(true);
    }
  });

  it("DM video keeps the motion gate without the admin gate; support video is exempt", () => {
    const base = { mimeType: "video/mp4", role: "user", quickPostsEnabled: true, galleryEnabled: false };
    expect(uploadGate({ ...base, category: "message", motionEnabled: false }).ok).toBe(false);
    expect(uploadGate({ ...base, category: "message", motionEnabled: true }).ok).toBe(true);
    expect(uploadGate({ ...base, category: "support", motionEnabled: false }).ok).toBe(true);
  });

  it("gallery uploads require gallery_enabled (both states)", () => {
    const base = { category: "gallery", mimeType: "image/png", role: "user", motionEnabled: false, quickPostsEnabled: true };
    expect(uploadGate({ ...base, galleryEnabled: false }).ok).toBe(false);
    expect(uploadGate({ ...base, galleryEnabled: true }).ok).toBe(true);
  });
});

describe("Spark attachments display mediaUrl end-to-end", () => {
  it("derives mediaUrl from the first image/video attachment", () => {
    const attachments = parsePostAttachments(JSON.stringify([
      { url: "/api/file/9", mimeType: "application/pdf", filename: "a.pdf" },
      { url: "/api/file/10", mimeType: "video/mp4", filename: "v.mp4", sizeBytes: 123 },
    ]));
    expect(attachments).toHaveLength(2);
    expect(sparkMediaUrl(null, attachments)).toBe("/api/file/10");
    expect(sparkMediaUrl("/api/file/1", attachments)).toBe("/api/file/1");
    expect(sparkMediaUrl(null, [])).toBeNull();
    expect(parsePostAttachments("not json")).toEqual([]);
    expect(parsePostAttachments(null)).toEqual([]);
  });

  it("caps Spark attachments and video size at creation", () => {
    const video = { url: "/api/file/1", mimeType: "video/mp4", sizeBytes: SPARK_VIDEO_MAX_BYTES + 1 };
    expect(validateSparkAttachments([video]).ok).toBe(false);
    expect(validateSparkAttachments([{ ...video, sizeBytes: SPARK_VIDEO_MAX_BYTES }]).ok).toBe(true);
    const five = Array.from({ length: 5 }, (_, i) => ({ url: `/api/file/${i}`, mimeType: "image/png" }));
    expect(validateSparkAttachments(five).ok).toBe(false);
    expect(validateSparkAttachments(five.slice(0, 4)).ok).toBe(true);
  });

  it("the sparks rail ships attachments + derived mediaUrl", () => {
    const controller = read("src/features/posts/post.controller.ts");
    expect(controller).toContain("attachments: postsTable.attachments");
    expect(controller).toContain("mediaUrl: sparkMediaUrl(row.imageUrl, attachments)");
    expect(controller).toContain("validateSparkAttachments(parsedAttachments)");
  });
});

describe("Studio server gate matches the admin-only UI", () => {
  it("GET /feed/motion requires the flag and admin", () => {
    const routes = read("src/features/posts/post.routes.ts");
    expect(routes).toContain('requireFeatureFlag("motion_enabled"), requireAdmin');
  });

  it("motion feed excludes Sparks and post creation gates public video", () => {
    const controller = read("src/features/posts/post.controller.ts");
    expect(controller).toContain('ne(postsTable.type, "spark")');
    expect(controller).toContain("Motion Studio is admin-only");
  });
});

describe("flag-off leaks are closed", () => {
  it("Portfolio API filters series/chains by flag; portfolio decoupled from gallery", () => {
    const controller = read("src/features/profiles/profile.controller.ts");
    expect(controller).toContain("Portfolio items are decoupled from gallery_enabled");
    expect(controller).toContain('isFeatureEnabled("series_enabled")');
    expect(controller).toContain('isFeatureEnabled("chains_enabled")');
    expect(controller).toContain("seriesEnabled ? db.selectDistinct");
    expect(controller).toContain("chainsEnabled ? db.select");
  });

  it("DM context cards check their feature flag before showing titles", () => {
    const service = read("src/features/messaging/messaging.service.ts");
    expect(service).toContain('series: "series_enabled"');
    expect(service).toContain('chain: "chains_enabled"');
    expect(service).toContain('project: "gallery_enabled"');
    expect(service).toContain("if (flag && !(await isFeatureEnabled(flag))) return null;");
    expect(service).toContain("contextType: contextCard?.type ?? null");
  });
});

describe("series postCount drift + cover validation", () => {
  it("cover accepts uploaded/https URLs and clearing, rejects dangerous URLs", () => {
    expect(seriesCoverImageSchema.parse("/api/file/12")).toBe("/api/file/12");
    expect(seriesCoverImageSchema.parse("https://example.com/c.jpg")).toBe("https://example.com/c.jpg");
    expect(seriesCoverImageSchema.parse("")).toBeNull();
    expect(seriesCoverImageSchema.parse(null)).toBeNull();
    expect(() => seriesCoverImageSchema.parse("javascript:alert(1)")).toThrow();
    expect(() => seriesCoverImageSchema.parse("data:image/png;base64,AAAA")).toThrow();
    expect(() => seriesCoverImageSchema.parse(`https://example.com/${"a".repeat(3000)}`)).toThrow();
  });

  it("counts are recomputed from assignments, never incremented", () => {
    const routes = read("src/features/series/series.routes.ts");
    expect(routes).toContain("recomputeSeriesPostCount(series.id)");
    expect(routes).not.toContain("series.postCount + 1");
    expect(routes).not.toContain("series.postCount - 1");
    expect(routes).toContain("assertOwnedMediaUrls(req.currentUser.id, [req.body.coverImage])");
    const service = read("src/features/posts/post.service.ts");
    expect(service).toContain("recomputeSeriesPostCounts([post.seriesId])");
    expect(service).toContain("recomputeSeriesPostCounts(affectedSeriesIds");
    const controller = read("src/features/posts/post.controller.ts");
    expect(controller).toContain("series.userId !== viewerId");
  });
});

describe("private chains, invite throttle, entryCount privacy", () => {
  const privateChain = { isPublic: false, creatorId: 1 };
  const publicChain = { isPublic: true, creatorId: 1 };

  it("private chain is creator-only for view/add/invite", () => {
    expect(canViewChain(privateChain, 1)).toBe(true);
    expect(canViewChain(privateChain, 2)).toBe(false);
    expect(canViewChain(privateChain, null)).toBe(false);
    expect(canAddChainLink(privateChain, 2)).toBe(false);
    expect(canAddChainLink(privateChain, 1)).toBe(true);
    expect(canAddChainLink(publicChain, 2)).toBe(true);
    expect(canInviteToChain(publicChain, 2)).toBe(false);
    expect(canInviteToChain(publicChain, 1)).toBe(true);
    expect(canInviteToChain(privateChain, 2)).toBe(false);
  });

  it("invite throttle is wired and entryCount counts visible entries only", () => {
    expect(CHAIN_INVITE_LIMIT.max).toBe(10);
    const routes = read("src/features/chains/chains.routes.ts");
    expect(routes).toContain('preventSpam("chain-invites"');
    expect(routes).toContain("canAddChainLink(chain, viewerId, { isInvitee: access.isInvitee, isAdmin: access.isAdmin })");
    expect(routes).toContain("canInviteToChain(chain, viewerId)");
    expect(routes).toContain("visibleEntryCountSql(viewerId)");
    expect(routes).not.toContain("count(*)::int from chain_entries where chain_id");
    expect(routes).toContain("isBlockedBetween(viewerId, target.id)");
  });
});

describe("expired Sparks cleanup is proposal-only", () => {
  it("the job counts and never deletes", () => {
    const service = read("src/features/scheduling/scheduling.service.ts");
    const job = service.slice(service.indexOf("export async function expireOldSparks"));
    const body = job.slice(0, job.indexOf("\nexport async function", 10));
    expect(body).toContain("dryRun: true");
    expect(body).not.toContain(".update(postsTable)");
    expect(body).not.toContain("isDeleted: true");
    expect(body).not.toContain(".delete(");
  });
});
