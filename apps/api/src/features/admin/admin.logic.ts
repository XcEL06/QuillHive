// Pure helpers for admin surfaces, kept DB-free so the permission and
// data-exposure rules are unit-testable.

/** Mask an email for staff who do not need the raw address (moderators). */
export function maskEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const at = email.lastIndexOf("@");
  if (at <= 0) return "***";
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const visible = local.slice(0, 1);
  return `${visible}***@${domain}`;
}

/**
 * Whether `actorRole` may apply a punitive/moderation action to an
 * account with `targetRole`. Super admins are never a moderation target;
 * admins may only be acted on by a super admin. This mirrors the ban
 * guard and must apply uniformly (warn, strike, reach, delete, spam
 * decisions) so a lesser-privileged route cannot bypass it.
 */
export function canModerateTarget(actorRole: string, targetRole: string, targetIsOfficialAccount = false): boolean {
  if (targetRole === "super_admin") return false;
  // Official platform accounts are trust-pinned like the owner: no
  // strikes/warns/bans against them from any staff route.
  if (targetIsOfficialAccount) return false;
  if (targetRole === "admin" && actorRole !== "super_admin") return false;
  return true;
}

export interface ClusterCandidate {
  id: number;
  createdAt: Date;
}

/**
 * Group accounts (already sorted by createdAt within one signup-IP-hash
 * bucket) into non-overlapping 24h windows of >= 3 accounts. A sliding
 * start is used: sparse early accounts must not hide a later cluster,
 * and accounts from an earlier window must not be recounted.
 */
export function clusterAccounts<T extends ClusterCandidate>(accounts: T[], windowMs = 24 * 60 * 60 * 1000, minSize = 3): T[][] {
  const sorted = [...accounts].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const clusters: T[][] = [];
  let start = 0;
  while (start < sorted.length) {
    const windowEnd = sorted[start].createdAt.getTime() + windowMs;
    let end = start;
    while (end < sorted.length && sorted[end].createdAt.getTime() <= windowEnd) end++;
    if (end - start >= minSize) {
      clusters.push(sorted.slice(start, end));
      start = end;
    } else {
      start++;
    }
  }
  return clusters;
}

export interface ReportLike {
  priority: string | null;
  reason: string | null;
}

/** Bucket pending reports by urgency without overflow spilling into "low". */
export function bucketReports<T extends ReportLike>(reports: T[], perBucket = 50): { high: T[]; medium: T[]; low: T[] } {
  const high: T[] = [];
  const medium: T[] = [];
  const low: T[] = [];
  for (const report of reports) {
    const isHigh = report.priority === "high" || report.priority === "urgent"
      || (typeof report.reason === "string" && report.reason.startsWith("[AI:HIGH]"));
    if (isHigh) {
      if (high.length < perBucket) high.push(report);
    } else if (report.priority === "normal") {
      if (medium.length < perBucket) medium.push(report);
    } else if (low.length < perBucket) {
      low.push(report);
    }
  }
  return { high, medium, low };
}

/** Clamp page/limit query params so negative/huge values cannot break SQL. */
export function parsePageParams(query: Record<string, unknown>, defaultLimit = 50, maxLimit = 100): { page: number; limit: number; offset: number } {
  const rawPage = Number(query.page);
  const rawLimit = Number(query.limit);
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(maxLimit, rawLimit) : defaultLimit;
  return { page, limit, offset: (page - 1) * limit };
}

export interface StaffReadablePost {
  isPublished: boolean;
  isDeleted?: boolean | null;
  visibility?: string | null;
  groupPrivacy?: string | null;
  groupType?: string | null;
}

/**
 * Whether a staff role may read a post's content through Admin.
 * Admins/super admins keep full inspection. Moderators are a
 * moderation role, not junior admins: they may read published,
 * non-private posts only, never drafts/scheduled/moderation-hidden
 * (unpublished), visibility="private" posts, posts in private/secret
 * groups, or deleted posts. Private/draft content escalates to an
 * admin instead of being browsable/searchable by every moderator.
 */
export function canStaffReadPost(role: string, post: StaffReadablePost): boolean {
  if (role === "admin" || role === "super_admin") return true;
  if (role !== "moderator") return false;
  if (!post.isPublished || post.isDeleted) return false;
  if (post.visibility === "private") return false;
  if (post.groupPrivacy === "private" || post.groupType === "secret") return false;
  return true;
}
