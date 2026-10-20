// Client-side theme state (D23). The first value is set by THEME_SCRIPT before paint; this module takes over after
// hydration: toggling, persisting, and following the system until the visitor has chosen.
export type Theme = 'light' | 'dark';

export const THEME_KEY = 'theme';
const DARK_QUERY = '(prefers-color-scheme: dark)';

export function parseTheme(value: unknown): Theme | null {
  return value === 'light' || value === 'dark' ? value : null;
}

/** The stored explicit choice, or null (nothing stored, invalid, or storage blocked). */
export function readStoredTheme(): Theme | null {
  try {
    return parseTheme(localStorage.getItem(THEME_KEY));
  } catch {
    return null;
  }
}

export function systemTheme(): Theme {
  try {
    return matchMedia(DARK_QUERY).matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

const listeners = new Set<() => void>();

function apply(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  listeners.forEach((listener) => listener());
}

/** What <html data-theme> says now (null on the server and before the head script ran). */
export function getThemeSnapshot(): Theme | null {
  return parseTheme(document.documentElement.dataset.theme);
}

export const getServerThemeSnapshot = (): Theme | null => null;

/** Switches theme instantly and remembers the choice (best effort: blocked storage is ignored). */
export function toggleTheme(): Theme {
  const next: Theme = (getThemeSnapshot() ?? systemTheme()) === 'dark' ? 'light' : 'dark';
  apply(next);
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    /* storage unavailable: the choice lasts for this page view */
  }
  return next;
}

let media: MediaQueryList | null = null;

function onSystemChange(): void {
  // D23: follow the system only while the visitor has not chosen.
  if (readStoredTheme() === null) apply(systemTheme());
}

/** For useSyncExternalStore. Listens to the system theme while anyone is subscribed. */
export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    try {
      media = matchMedia(DARK_QUERY);
      media.addEventListener('change', onSystemChange);
    } catch {
      media = null;
    }
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && media) {
      media.removeEventListener('change', onSystemChange);
      media = null;
    }
  };
}
