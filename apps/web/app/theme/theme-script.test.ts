import { describe, expect, it } from 'vitest';
import { THEME_SCRIPT } from './theme-script';

type Fake = {
  stored?: string | null;
  storageThrows?: boolean;
  systemDark?: boolean;
  matchMediaThrows?: boolean;
};

/** Runs the inline script in a function scope with fake browser globals; returns the resulting data-theme. */
function run(fake: Fake): string | undefined {
  const root: { dataset: Record<string, string> } = { dataset: {} };
  const document = { documentElement: root };
  const matchMedia = (query: string) => {
    if (fake.matchMediaThrows) throw new Error('no matchMedia');
    return { matches: query === '(prefers-color-scheme: dark)' && fake.systemDark === true };
  };
  const localStorage = {
    getItem(key: string) {
      if (fake.storageThrows) throw new Error('boom');
      return key === 'theme' ? (fake.stored ?? null) : null;
    },
  };
  new Function('document', 'matchMedia', 'localStorage', THEME_SCRIPT)(document, matchMedia, localStorage);
  return root.dataset.theme;
}

describe('THEME_SCRIPT', () => {
  it('is a string', () => {
    expect(typeof THEME_SCRIPT).toBe('string');
  });

  it.each([
    ['light', 'light'],
    ['dark', 'dark'],
  ])('uses the stored choice %s over the system theme', (stored, expected) => {
    expect(run({ stored, systemDark: expected === 'light' })).toBe(expected);
  });

  it('follows the system when nothing is stored', () => {
    expect(run({ stored: null, systemDark: true })).toBe('dark');
    expect(run({ stored: null, systemDark: false })).toBe('light');
  });

  it('ignores an invalid stored value', () => {
    expect(run({ stored: 'banana', systemDark: true })).toBe('dark');
    expect(run({ stored: 'banana', systemDark: false })).toBe('light');
    expect(run({ stored: '', systemDark: true })).toBe('dark');
    expect(run({ stored: 'Dark', systemDark: false })).toBe('light');
  });

  it('falls back to the system theme when storage throws', () => {
    expect(run({ storageThrows: true, systemDark: true })).toBe('dark');
    expect(run({ storageThrows: true, systemDark: false })).toBe('light');
  });

  it('falls back to the system theme when merely reading localStorage throws', () => {
    // The parameter shadowing above cannot model a throwing global getter, so evaluate against a real global.
    const root = { dataset: {} as Record<string, string> };
    const g = globalThis as Record<string, unknown>;
    const saved = { document: g.document, matchMedia: g.matchMedia, hadStorage: 'localStorage' in g };
    g.document = { documentElement: root };
    g.matchMedia = () => ({ matches: true });
    Object.defineProperty(g, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    try {
      new Function(THEME_SCRIPT)();
    } finally {
      delete g.localStorage;
      g.document = saved.document;
      g.matchMedia = saved.matchMedia;
    }
    expect(root.dataset.theme).toBe('dark');
  });

  it('uses light when there is no storage and no matchMedia', () => {
    expect(run({ storageThrows: true, matchMediaThrows: true })).toBe('light');
  });
});
