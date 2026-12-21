import { create } from 'zustand';

type Theme = 'dark' | 'light';

function storedTheme(): Theme {
  try {
    const stored = localStorage.getItem('quillhive_theme');
    if (stored === 'dark' || stored === 'light') return stored;
  } catch {
    /* ignore */
  }
  return 'light';
}

function applyTheme(theme: Theme) {
  const root = window.document.documentElement;
  root.classList.remove('light', 'dark');
  root.classList.add(theme);
  try {
    localStorage.setItem('quillhive_theme', theme);
  } catch {
    /* ignore */
  }
}

interface ThemeState {
  theme: Theme;
  toggleTheme: () => void;
  setTheme: (theme: Theme) => void;
}

// Single shared store: previously each useTheme() call had its own state,
// so toggling in Settings desynced the header toggle in AppLayout (and
// vice versa), making the appearance setting look like it reverted.
export const useTheme = create<ThemeState>((set, get) => ({
  theme: typeof window === 'undefined' ? 'light' : storedTheme(),
  toggleTheme: () => {
    const next = get().theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    set({ theme: next });
  },
  setTheme: (theme) => {
    applyTheme(theme);
    set({ theme });
  },
}));

if (typeof window !== 'undefined') {
  applyTheme(useTheme.getState().theme);
}
