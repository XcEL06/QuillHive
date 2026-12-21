/**
 * "What best describes you" — QuillHive is for everyone, not only
 * professionals. The stored field is still `identityType` (text column, no
 * DB enum), and every legacy value remains valid so existing profiles and
 * old API clients keep working; creator/hobbyist/other were added.
 */
export const IDENTITY_VALUES = [
  'everyone',
  'creator',
  'reader',
  'writer',
  'artist',
  'professional',
  'student',
  'builder',
  'hobbyist',
  'community',
  'other',
] as const;

export type IdentityValue = (typeof IDENTITY_VALUES)[number];

/** i18n key + English fallback for each identity value. */
export const IDENTITY_LABEL_KEYS: Record<IdentityValue, { key: string; fallback: string }> = {
  everyone: { key: 'profile.member', fallback: 'Member' },
  creator: { key: 'profile.creator', fallback: 'Creator' },
  reader: { key: 'profile.reader', fallback: 'Reader' },
  writer: { key: 'profile.writer', fallback: 'Writer' },
  artist: { key: 'profile.artist', fallback: 'Artist' },
  professional: { key: 'profile.professional', fallback: 'Professional' },
  student: { key: 'profile.student', fallback: 'Student' },
  builder: { key: 'profile.builder', fallback: 'Builder' },
  hobbyist: { key: 'profile.hobbyist', fallback: 'Hobbyist' },
  community: { key: 'profile.community', fallback: 'Community' },
  other: { key: 'profile.otherIdentity', fallback: 'Other' },
};

export function identityLabel(
  value: string | null | undefined,
  t: (key: string, fallback?: string) => string,
): string | null {
  if (!value) return null;
  const entry = IDENTITY_LABEL_KEYS[value as IdentityValue];
  return entry ? t(entry.key, entry.fallback) : null;
}
