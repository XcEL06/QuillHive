import { create } from 'zustand';

export type ThemePreference = 'light' | 'dark' | 'system';
type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'quillhive_theme';

function storedPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'dark' || stored === 'light' || stored === 'system') return stored;
  } catch {
    /* ignore */
  }
  return 'system';
}

function systemTheme(): ResolvedTheme {
  return typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

function resolve(preference: ThemePreference): ResolvedTheme {
  return preference === 'system' ? systemTheme() : preference;
}

function applyTheme(theme: ResolvedTheme) {
  const root = window.document.documentElement;
  root.classList.remove('light', 'dark');
  root.classList.add(theme);
  root.style.colorScheme = theme;
}

function persist(preference: ThemePreference) {
  try {
    localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    /* ignore */
  }
}

interface ThemeState {
  /** Resolved theme actually applied ('system' resolved via the OS). */
  theme: ResolvedTheme;
  /** What the user chose in Settings, including 'system'. */
  preference: ThemePreference;
  toggleTheme: () => void;
  setTheme: (preference: ThemePreference) => void;
}

// Single shared store: previously each useTheme() call had its own state,
// so toggling in Settings desynced the header toggle in AppLayout (and
// vice versa), making the appearance setting look like it reverted.
export const useTheme = create<ThemeState>((set, get) => ({
  preference: typeof window === 'undefined' ? 'system' : storedPreference(),
  theme: typeof window === 'undefined' ? 'light' : resolve(storedPreference()),
  toggleTheme: () => {
    const next: ThemePreference = get().theme === 'dark' ? 'light' : 'dark';
    persist(next);
    applyTheme(next);
    set({ preference: next, theme: next });
  },
  setTheme: (preference) => {
    persist(preference);
    const theme = resolve(preference);
    applyTheme(theme);
    set({ preference, theme });
  },
}));

if (typeof window !== 'undefined') {
  applyTheme(useTheme.getState().theme);
  // Follow OS changes live while the preference is 'system'.
  window.matchMedia?.('(prefers-color-scheme: dark)')
    .addEventListener?.('change', () => {
      const { preference } = useTheme.getState();
      if (preference !== 'system') return;
      const theme = systemTheme();
      applyTheme(theme);
      useTheme.setState({ theme });
    });
}
