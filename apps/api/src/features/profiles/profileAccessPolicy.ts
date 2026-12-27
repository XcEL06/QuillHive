export function canViewProfileWithSignals(input: {
  profileUserId: number;
  viewerId: number | null;
  profileVisibility: string;
  isBlocked: boolean;
  isFollowing: boolean;
  /** Deactivated accounts are hidden from everyone but the owner. */
  deactivatedAt?: Date | string | null;
}): boolean {
  if (input.viewerId === input.profileUserId) return true;
  if (input.deactivatedAt) return false;
  if (input.isBlocked) return false;
  if (input.profileVisibility === "public") return true;
  return input.profileVisibility === "followers" && input.viewerId !== null && input.isFollowing;
}
