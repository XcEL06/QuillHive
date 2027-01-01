/**
 * Text-size preference (Settings → Appearance).
 *
 * Two layers, mirroring the Sparks-rail pref:
 *  - localStorage (`qh_text_size`) is read synchronously before first
 *    paint (public/theme-init.js) and on store init, so the chosen size
 *    applies instantly on this device, signed in or not, even if the
 *    account save fails.
 *  - The account copy (`users.text_size`, via
 *    PATCH /api/users/me/settings) carries the choice to other devices.
 *    It arrives with the auth user payload, so reading it costs no
 *    extra request.
 *
 * The local record tracks whether it is `synced` with the account and
 * which user it belongs to, so reconciliation can tell "changed on
 * another device" (local synced, account differs → adopt account) from
 * "changed here, save never landed" (local unsynced → keep local and
 * re-save). A record belonging to a different user is ignored for
 * account purposes (shared device) but still sizes this device until
 * the signed-in user's own preference resolves.
 */

export const TEXT_SIZES = ["small", "default", "large", "extra-large"] as const;
export type TextSize = (typeof TEXT_SIZES)[number];

export const DEFAULT_TEXT_SIZE: TextSize = "default";

/** Root font-size multiplier per option (applied via CSS in index.css). */
export const TEXT_SIZE_SCALES: Record<TextSize, number> = {
  small: 0.875,
  default: 1,
  large: 1.125,
  "extra-large": 1.25,
};

export const TEXT_SIZE_STORAGE_KEY = "qh_text_size";

export function isTextSize(value: unknown): value is TextSize {
  return typeof value === "string" && (TEXT_SIZES as readonly string[]).includes(value);
}

export interface LocalTextSize {
  value: TextSize;
  userId: number | string | null;
  /** True when this value is known to match the account copy. */
  synced: boolean;
}

type StorageLike = Pick<Storage, "getItem"> | Pick<Storage, "setItem"> | null | undefined;

function defaultStorage(): Storage | null {
  return typeof window !== "undefined" ? window.localStorage : null;
}

/** Stored local choice, or null when this device has never chosen. */
export function readLocalTextSize(
  storage: StorageLike = defaultStorage(),
): LocalTextSize | null {
  try {
    const raw = (storage as Pick<Storage, "getItem"> | null)?.getItem(TEXT_SIZE_STORAGE_KEY);
    if (!raw) return null;
    // Tolerate a plain-string value (older/manual writes).
    if (isTextSize(raw)) return { value: raw, userId: null, synced: false };
    const parsed = JSON.parse(raw) as Partial<LocalTextSize>;
    if (!isTextSize(parsed.value)) return null;
    return {
      value: parsed.value,
      userId: parsed.userId ?? null,
      synced: parsed.synced === true,
    };
  } catch {
    // Private-mode / storage-disabled / corrupt JSON: account copy decides.
    return null;
  }
}

export function writeLocalTextSize(
  record: LocalTextSize,
  storage: StorageLike = defaultStorage(),
): void {
  try {
    (storage as Pick<Storage, "setItem"> | null)?.setItem(
      TEXT_SIZE_STORAGE_KEY,
      JSON.stringify(record),
    );
  } catch {
    // Non-fatal: the account copy still persists the choice.
  }
}

export interface TextSizeResolution {
  /** What the app should render at right now. */
  value: TextSize;
  /** Local record to mirror into localStorage, when adopting the account copy. */
  mirrorToLocal: LocalTextSize | null;
  /** Value to re-save to the account, when an unsynced local choice stands. */
  saveToAccount: TextSize | null;
}

/**
 * Reconcile this device's record with the signed-in account copy.
 * `account` undefined means the auth payload has not carried it yet.
 */
export function resolveTextSize(
  local: LocalTextSize | null,
  account: unknown,
  userId: number | string | null | undefined,
): TextSizeResolution {
  const accountValue = isTextSize(account) ? account : null;
  const localIsMine =
    local !== null && (local.userId === null || String(local.userId) === String(userId));

  if (local && localIsMine && !local.synced) {
    // Most recent action on this device; its account save may not have
    // landed. Keep it and re-save if the account disagrees (or is
    // unknown — saving is idempotent).
    return {
      value: local.value,
      mirrorToLocal: null,
      saveToAccount: accountValue === local.value ? null : local.value,
    };
  }
  if (accountValue !== null) {
    // Account is authoritative: fresh device, another user's record, or
    // a synced local record the account has since moved past.
    const mirror: LocalTextSize = { value: accountValue, userId: userId ?? null, synced: true };
    const alreadyMirrored =
      local !== null &&
      localIsMine &&
      local.synced &&
      local.value === accountValue &&
      String(local.userId) === String(userId);
    return {
      value: accountValue,
      mirrorToLocal: alreadyMirrored ? null : mirror,
      saveToAccount: null,
    };
  }
  // No account copy yet: keep whatever this device already shows.
  return { value: local?.value ?? DEFAULT_TEXT_SIZE, mirrorToLocal: null, saveToAccount: null };
}
