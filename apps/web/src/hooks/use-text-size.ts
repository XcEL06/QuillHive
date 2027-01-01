import { create } from 'zustand';
import { apiFetch } from '@/lib/api';
import {
  DEFAULT_TEXT_SIZE,
  isTextSize,
  readLocalTextSize,
  resolveTextSize,
  writeLocalTextSize,
  type TextSize,
} from '@/lib/textSizePref';

export type { TextSize };
export { TEXT_SIZES, TEXT_SIZE_SCALES } from '@/lib/textSizePref';

/**
 * Global text size. Applying sets `data-text-size` on <html>; index.css
 * turns that into a root font-size scale, so every rem-based utility
 * (posts, nav, Messages, Workspace, Admin — the whole app) grows or
 * shrinks together, plus explicit overrides for the fixed-px text
 * utilities. public/theme-init.js sets the attribute before first
 * paint from the same localStorage record.
 */
function applyTextSize(value: TextSize) {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.textSize = value;
}

interface TextSizeState {
  textSize: TextSize;
  /**
   * User picked a size in Settings: apply + persist on this device
   * immediately, then save to the account (when signed in). Resolves
   * false when the account save failed — the device choice still
   * stands and is re-saved on next sign-in (see reconcileTextSize).
   */
  setTextSize: (value: TextSize, userId?: number | string | null) => Promise<boolean>;
  /**
   * Reconcile with the account copy from the auth payload: adopt a
   * size chosen on another device, or re-save an unsynced local one.
   * Safe to call on every auth change; no-ops when already in sync.
   */
  reconcileTextSize: (account: unknown, userId: number | string | null | undefined) => void;
}

// Single shared store, like useTheme: Settings, App and any future
// surface must never disagree about the current size.
export const useTextSize = create<TextSizeState>((set, get) => ({
  textSize:
    typeof window === 'undefined'
      ? DEFAULT_TEXT_SIZE
      : (readLocalTextSize()?.value ?? DEFAULT_TEXT_SIZE),

  setTextSize: async (value, userId) => {
    if (!isTextSize(value)) return false;
    applyTextSize(value);
    set({ textSize: value });
    writeLocalTextSize({ value, userId: userId ?? null, synced: userId == null });
    if (userId == null) return true;
    try {
      const res = await apiFetch('/api/users/me/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ textSize: value }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // Only mark synced if the user has not already picked another size.
      if (get().textSize === value) {
        writeLocalTextSize({ value, userId, synced: true });
      }
      return true;
    } catch {
      return false;
    }
  },

  reconcileTextSize: (account, userId) => {
    if (userId == null) return;
    const resolved = resolveTextSize(readLocalTextSize(), account, userId);
    if (resolved.mirrorToLocal) writeLocalTextSize(resolved.mirrorToLocal);
    if (resolved.value !== get().textSize) {
      applyTextSize(resolved.value);
      set({ textSize: resolved.value });
    } else {
      applyTextSize(resolved.value);
    }
    if (resolved.saveToAccount !== null) {
      // Fire-and-forget re-save of a choice whose first save failed.
      void get().setTextSize(resolved.saveToAccount, userId);
    }
  },
}));

if (typeof window !== 'undefined') {
  applyTextSize(useTextSize.getState().textSize);
  // Keep open tabs in step when the size changes in another tab.
  window.addEventListener('storage', (event) => {
    if (event.key !== 'qh_text_size') return;
    const value = readLocalTextSize()?.value;
    if (value && value !== useTextSize.getState().textSize) {
      applyTextSize(value);
      useTextSize.setState({ textSize: value });
    }
  });
}
