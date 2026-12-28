/**
 * Own-entry Library edit rules (pure, unit-testable).
 *
 * Pre-moderation is the Library's contract: nothing public was not
 * reviewed. So an edit that changes content on an APPROVED entry sends
 * it back to the pending queue (invisible until re-approved) and the
 * admin queue is notified. Edits to pending/rejected/hidden entries
 * also land in pending — that is how a rejected author fixes and
 * resubmits. A no-op edit (same content) changes nothing and keeps the
 * current moderation state, so authors are not punished for opening
 * the editor and saving without changes.
 */

export interface LibraryEditableFields {
  title?: string;
  summary?: string;
  body?: string | null;
  category?: string;
  contentType?: string;
  tags?: string[];
  mediaUrl?: string | null;
  thumbnailUrl?: string | null;
  externalUrl?: string | null;
  license?: string;
  isPublic?: boolean;
}

const CONTENT_KEYS = [
  "title", "summary", "body", "category", "contentType", "tags",
  "mediaUrl", "thumbnailUrl", "externalUrl", "license",
] as const;

function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => value === b[index]);
  }
  return (a ?? null) === (b ?? null);
}

/** True when any content-bearing field actually differs from the stored row. */
export function libraryContentChanged(
  current: Record<string, unknown>,
  updates: LibraryEditableFields,
): boolean {
  return CONTENT_KEYS.some(
    (key) => updates[key] !== undefined && !sameValue(current[key], updates[key]),
  );
}

export interface LibraryEditOutcome {
  /** Moderation status after the edit. */
  moderationStatus: string;
  isApproved: boolean;
  /** True when the entry (re-)entered the admin review queue. */
  reenteredReview: boolean;
}

export function libraryEditOutcome(
  currentStatus: string,
  currentApproved: boolean,
  contentChanged: boolean,
  isPublicAfter: boolean,
): LibraryEditOutcome {
  if (!contentChanged) {
    return {
      moderationStatus: currentStatus,
      isApproved: currentApproved,
      reenteredReview: false,
    };
  }
  // Changed content is unreviewed content. It re-enters the queue
  // whether the entry was approved, rejected or hidden; a private
  // entry still goes through review before it can ever be public.
  void isPublicAfter;
  return { moderationStatus: "pending", isApproved: false, reenteredReview: true };
}
