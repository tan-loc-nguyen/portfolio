import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getThemeSnapshot, parseTheme, readStoredTheme, subscribeTheme, toggleTheme } from './theme';

type Listener = () => void;

function setup(opts: { stored?: string | null; storageThrows?: boolean; systemDark?: boolean }) {
  const root = { dataset: {} as Record<string, string> };
  const store = new Map<string, string>();
  if (opts.stored != null) store.set('theme', opts.stored);
  const mqListeners = new Set<Listener>();
  const mq = {
    matches: opts.systemDark ?? false,
    addEventListener: (_: string, l: Listener) => mqListeners.add(l),
    removeEventListener: (_: string, l: Listener) => mqListeners.delete(l),
  };
  vi.stubGlobal('document', { documentElement: root });
  vi.stubGlobal('matchMedia', () => mq);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => {
      if (opts.storageThrows) throw new Error('blocked');
      return store.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (opts.storageThrows) throw new Error('blocked');
      store.set(k, v);
    },
  });
  return {
    root,
    store,
    setSystem(dark: boolean) {
      mq.matches = dark;
      mqListeners.forEach((l) => l());
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('parseTheme', () => {
  it('accepts only light and dark', () => {
    expect(parseTheme('light')).toBe('light');
    expect(parseTheme('dark')).toBe('dark');
    for (const bad of ['banana', '', 'Dark', null, undefined, 1, {}]) expect(parseTheme(bad)).toBeNull();
  });
});

describe('toggleTheme', () => {
  beforeEach(() => vi.useRealTimers());

  it('switches, applies at once and persists', () => {
    const env = setup({ stored: null, systemDark: true });
    env.root.dataset.theme = 'dark';
    expect(toggleTheme()).toBe('light');
    expect(env.root.dataset.theme).toBe('light');
    expect(env.store.get('theme')).toBe('light');
    expect(toggleTheme()).toBe('dark');
    expect(env.store.get('theme')).toBe('dark');
  });

  it('still switches when storage throws', () => {
    const env = setup({ storageThrows: true, systemDark: true });
    env.root.dataset.theme = 'dark';
    expect(readStoredTheme()).toBeNull();
    expect(toggleTheme()).toBe('light');
    expect(env.root.dataset.theme).toBe('light');
  });

  it('notifies subscribers', () => {
    const env = setup({ systemDark: false });
    env.root.dataset.theme = 'light';
    const seen: (string | null)[] = [];
    const off = subscribeTheme(() => seen.push(getThemeSnapshot()));
    toggleTheme();
    expect(seen).toEqual(['dark']);
    off();
    toggleTheme();
    expect(seen).toEqual(['dark']);
  });
});

describe('system theme changes (D23)', () => {
  it('are followed while no choice is stored', () => {
    const env = setup({ systemDark: false });
    env.root.dataset.theme = 'light';
    const off = subscribeTheme(() => {});
    env.setSystem(true);
    expect(env.root.dataset.theme).toBe('dark');
    env.setSystem(false);
    expect(env.root.dataset.theme).toBe('light');
    // following the system never writes a choice
    expect(env.store.has('theme')).toBe(false);
    off();
  });

  it('are ignored after an explicit choice', () => {
    const env = setup({ systemDark: true });
    env.root.dataset.theme = 'dark';
    const off = subscribeTheme(() => {});
    toggleTheme(); // light, stored
    env.setSystem(false);
    env.setSystem(true);
    expect(env.root.dataset.theme).toBe('light');
    off();
  });

  it('stop being listened to after the last unsubscribe', () => {
    const env = setup({ systemDark: false });
    env.root.dataset.theme = 'light';
    subscribeTheme(() => {})();
    env.setSystem(true);
    expect(env.root.dataset.theme).toBe('light');
  });
});
