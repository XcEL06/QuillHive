/**
 * In-app navigation history.
 *
 * Why this exists: `document.referrer` only describes the page that
 * loaded the app — it is empty for every in-app (SPA) navigation, so a
 * back button keyed on it always fell back to Home. Instead we record
 * each in-app location as it is visited (sessionStorage, so it survives
 * reloads in the same tab) and treat "there is a previous in-app entry"
 * as the signal that browser/phone back returns to the previous page.
 */

const STORAGE_KEY = "quillhive_nav_stack";
const MAX_ENTRIES = 50;

function readStack(): string[] {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeStack(stack: string[]) {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stack.slice(-MAX_ENTRIES)));
  } catch {
    // Storage unavailable (private mode): back falls back gracefully.
  }
}

/** Record a visited in-app location (path + search). */
export function recordNavigation(path: string) {
  if (!path.startsWith("/")) return;
  const stack = readStack();
  if (stack[stack.length - 1] === path) return;
  // Browser back to an earlier entry: trim the stack to that entry
  // instead of growing it with a duplicate.
  const existing = stack.lastIndexOf(path);
  if (existing >= 0 && existing < stack.length - 1) {
    writeStack(stack.slice(0, existing + 1));
    return;
  }
  stack.push(path);
  writeStack(stack);
}

/** Previous in-app location, or null on a deep link / fresh tab. */
export function previousInAppPath(currentPath: string): string | null {
  const stack = readStack();
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (stack[i] !== currentPath) return stack[i];
  }
  return null;
}

export function hasInAppHistory(currentPath: string): boolean {
  return previousInAppPath(currentPath) !== null;
}
