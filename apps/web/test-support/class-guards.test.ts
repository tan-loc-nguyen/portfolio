import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Class-name guards for the contrast rules the 7.1 review settled (see the tokens in app/theme/tokens.css).
const ROOT = fileURLToPath(new URL('..', import.meta.url));

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : tsxFiles(path);
    return path.endsWith('.tsx') ? [path] : [];
  });
}

/** Every quoted string (", ', `) in the source that looks like a class list: the unit these rules apply to. */
export function classStrings(source: string): string[] {
  return [...source.matchAll(/(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)].map((m) => m[2]!).filter((s) => /\s|^[\w:[\]/.-]+$/.test(s));
}

const tokens = (s: string) => s.split(/\s+/).filter(Boolean);

/** `text-fg`, `text-muted`, `text-accent` (any variant prefix, any opacity suffix) are not allowed with `bg-bg2`. */
export function bg2Violations(classList: string): string[] {
  const t = tokens(classList);
  if (!t.some((c) => /(^|:)bg-bg2(\/\d+)?$/.test(c))) return [];
  return t.filter((c) => /(^|:)text-(fg|muted|accent)(\/\d+)?$/.test(c));
}

/** `border-line`, `border-b-line`, `divide-line`, `ring-line`, `outline-line` ... */
export function lineBorders(classList: string): string[] {
  return tokens(classList).filter((c) => /(^|:)(border|divide|ring|outline)(-[a-z]+)?-line(\/\d+)?$/.test(c));
}

// Decorative rules and non-interactive tags only (WCAG 1.4.11 needs 3:1 for the boundary of CONTROLS; --line is
// 3.05:1 on --bg but about 2.7:1 on --bg2). Add a file here only with a reason.
const LINE_BORDER_EXCEPTIONS: Record<string, string> = {
  'app/sections/Header.tsx': 'decorative rule under the sticky header',
  'app/sections/ChipList.tsx': 'non-interactive skill/tech tags (D7: no pixel corners, nothing to press)',
};

describe('class guards (detectors)', () => {
  it('flags text-fg / text-muted / text-accent next to bg-bg2, including variants', () => {
    expect(bg2Violations('bg-bg2 text-fg p-4')).toEqual(['text-fg']);
    expect(bg2Violations('p-4 text-muted bg-bg2')).toEqual(['text-muted']);
    expect(bg2Violations('bg-bg2 hover:text-accent')).toEqual(['hover:text-accent']);
    expect(bg2Violations('bg-bg2 text-fg/80')).toEqual(['text-fg/80']);
  });

  it('accepts the allowed texts on bg-bg2 and the other texts elsewhere', () => {
    expect(bg2Violations('bg-bg2 text-fg-on-bg2')).toEqual([]);
    expect(bg2Violations('bg-bg2 text-fg-strong')).toEqual([]);
    expect(bg2Violations('bg-bg text-fg text-muted')).toEqual([]);
    expect(bg2Violations('text-fg')).toEqual([]);
  });

  it('flags --line borders, rings and dividers', () => {
    expect(lineBorders('border border-line')).toEqual(['border-line']);
    expect(lineBorders('border-b-2 border-b-line')).toEqual(['border-b-line']);
    expect(lineBorders('hover:ring-line divide-line')).toEqual(['hover:ring-line', 'divide-line']);
    expect(lineBorders('border-fg-strong border-2')).toEqual([]);
  });

  it('extracts class strings from source text', () => {
    expect(classStrings(`<p className="bg-bg2 text-fg">x</p>`)).toContain('bg-bg2 text-fg');
    expect(classStrings('const c = `a b`;')).toContain('a b');
  });
});

describe('class guards (app/**/*.tsx)', () => {
  const files = tsxFiles(join(ROOT, 'app')).map((path) => ({
    rel: relative(ROOT, path).split(sep).join('/'),
    source: readFileSync(path, 'utf8'),
  }));

  it('finds the component files', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it('never puts text-fg, text-muted or text-accent on bg-bg2 (use text-fg-on-bg2: 4.39:1 and 4.14:1 in light)', () => {
    const offenders = files.flatMap(({ rel, source }) =>
      classStrings(source).flatMap((s) => bg2Violations(s).map((c) => `${rel}: "${s}" -> ${c}`)),
    );
    expect(offenders).toEqual([]);
  });

  it('keeps --line out of the borders of interactive controls (button, chip, input, sheet use --fg / --fg-strong)', () => {
    const offenders = files
      .filter(({ rel }) => !(rel in LINE_BORDER_EXCEPTIONS))
      .flatMap(({ rel, source }) => classStrings(source).flatMap((s) => lineBorders(s).map((c) => `${rel}: ${c}`)));
    expect(offenders).toEqual([]);
  });

  it('the exceptions still exist and still use --line (no stale entries)', () => {
    for (const rel of Object.keys(LINE_BORDER_EXCEPTIONS)) {
      const file = files.find((f) => f.rel === rel);
      expect(file, rel).toBeDefined();
      expect(classStrings(file!.source).some((s) => lineBorders(s).length > 0), rel).toBe(true);
    }
  });
});
