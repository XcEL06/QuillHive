/**
 * Stored notification messages are verb-only ("liked your post"); the UI
 * prepends the actor's name. Callers historically stored "Jane liked
 * your post", which rendered as "Jane Jane liked your post". Strip a
 * leading actor name (display name, username, or @username) centrally
 * so every caller — and legacy rows at render time — is fixed at once.
 */
export function stripActorPrefix(
  message: string,
  actor: { displayName?: string | null; username?: string | null } | null | undefined,
): string {
  if (!actor) return message;
  const names = [actor.displayName, actor.username, actor.username ? `@${actor.username}` : null]
    .filter((n): n is string => Boolean(n && n.trim()));
  for (const name of names) {
    if (message.startsWith(`${name} `)) {
      const rest = message.slice(name.length + 1).trimStart();
      // Only strip when what follows still reads as a verb phrase, not
      // when the name is genuinely the start of a sentence.
      if (rest && /^[a-z]/.test(rest)) return rest;
    }
  }
  return message;
}
