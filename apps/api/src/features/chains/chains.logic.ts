/**
 * Pure chain access policy (no DB imports) so the private-chain guards
 * are unit-testable.
 *
 * A private chain is creator-only today: there is no member/invitee ACL
 * table, and GET /chains/:id already refuses non-creators. Adding a link
 * and inviting must follow the same rule — previously POST
 * /chains/:id/entries had no private check at all, so anyone who knew
 * (or guessed) a private chain's id could add a link to it, and anyone
 * could invite anyone to any public chain, unthrottled.
 */
export function canViewChain(
  chain: { isPublic: boolean | null; creatorId: number },
  viewerId: number | null,
): boolean {
  return chain.isPublic === true || (viewerId !== null && chain.creatorId === viewerId);
}

export function canAddChainLink(
  chain: { isPublic: boolean | null; creatorId: number },
  viewerId: number,
): boolean {
  return canViewChain(chain, viewerId);
}

/** Invites are creator-only, matching the share sheet UI ("creator only"). */
export function canInviteToChain(
  chain: { isPublic: boolean | null; creatorId: number },
  viewerId: number,
): boolean {
  return chain.creatorId === viewerId;
}

/** Invite throttle: 10 invites/hour/member, same username at most twice/day. */
export const CHAIN_INVITE_LIMIT = {
  max: 10,
  windowMs: 60 * 60_000,
  duplicateWindowMs: 24 * 60 * 60_000,
  duplicateThreshold: 2,
} as const;
