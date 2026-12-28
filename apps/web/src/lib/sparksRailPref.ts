/**
 * Sparks rail hide/unhide preference.
 *
 * Two layers, deliberately:
 *  - localStorage (per user id) is read synchronously on first paint, so
 *    a user who hid the rail never sees it flash back on reload, and a
 *    toggle applies instantly even if the network save fails.
 *  - The account copy (`users.sparks_rail_hidden`, via
 *    PATCH /api/users/me/settings) carries the choice to other devices.
 *    It arrives with the auth user payload, so reading it costs no
 *    extra request.
 *
 * Reconciliation: a local value, when present, wins on this device (it
 * is the most recent action taken here, possibly one whose account
 * save never landed); the container re-saves it to the account when
 * the two disagree. With no local value, the account value is adopted
 * and mirrored into localStorage.
 */

export function sparksRailStorageKey(userId: number | string | null | undefined): string {
  return `qh_sparks_rail_hidden_${userId ?? "anon"}`;
}

/** Stored local choice, or null when this device has never toggled. */
export function readLocalSparksRailHidden(
  userId: number | string | null | undefined,
  storage: Pick<Storage, "getItem"> | null | undefined =
    typeof window !== "undefined" ? window.localStorage : null,
): boolean | null {
  try {
    const raw = storage?.getItem(sparksRailStorageKey(userId));
    if (raw === "1") return true;
    if (raw === "0") return false;
    return null;
  } catch {
    // Private-mode / storage-disabled: fall back to the account value.
    return null;
  }
}

export function writeLocalSparksRailHidden(
  userId: number | string | null | undefined,
  hidden: boolean,
  storage: Pick<Storage, "setItem"> | null | undefined =
    typeof window !== "undefined" ? window.localStorage : null,
): void {
  try {
    storage?.setItem(sparksRailStorageKey(userId), hidden ? "1" : "0");
  } catch {
    // Non-fatal: the account copy still persists the choice.
  }
}

export interface SparksRailPrefResolution {
  /** What the rail should render right now. */
  hidden: boolean;
  /** Local value to mirror into localStorage, when adopting the account copy. */
  mirrorToLocal: boolean | null;
  /** Value to re-save to the account, when a local choice disagrees with it. */
  saveToAccount: boolean | null;
}

export function resolveSparksRailHidden(
  local: boolean | null,
  account: boolean | null | undefined,
): SparksRailPrefResolution {
  if (local !== null) {
    return {
      hidden: local,
      mirrorToLocal: null,
      saveToAccount: account !== undefined && account !== null && account !== local ? local : null,
    };
  }
  if (typeof account === "boolean") {
    return { hidden: account, mirrorToLocal: account, saveToAccount: null };
  }
  return { hidden: false, mirrorToLocal: null, saveToAccount: null };
}
