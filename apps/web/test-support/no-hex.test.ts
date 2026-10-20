import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// D23: components never use raw colours. Scan app/, e2e/ and test-support/ for hex and colour functions.
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIRS = ['app', 'e2e', 'test-support'];
const EXTENSIONS = /\.(css|ts|tsx|js|jsx|mjs|html|svg)$/;
// tokens.css is the one home of colours; the others pin or compute with them.
const ALLOWED = new Set([
  'app/theme/tokens.css',
  'app/theme/tokens.test.ts',
  'test-support/no-hex.test.ts',
  'test-support/tokens.ts', // colour maths for the tests: formats computed-style strings
]);

export const COLOUR_PATTERNS: RegExp[] = [/#[0-9a-fA-F]{3,8}\b/, /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

export function findColourLiterals(source: string): string[] {
  const hits: string[] = [];
  source.split('\n').forEach((line, i) => {
    if (COLOUR_PATTERNS.some((p) => p.test(line))) hits.push(`${i + 1}: ${line.trim()}`);
  });
  return hits;
}

describe('colour literals', () => {
  it('detects hex and colour functions', () => {
    expect(findColourLiterals('a { color: #fff; }')).toHaveLength(1);
    expect(findColourLiterals('a { color: #FDF6E3; }')).toHaveLength(1);
    expect(findColourLiterals('a { color: rgb(0 0 0 / 0.5); }')).toHaveLength(1);
    expect(findColourLiterals('a { color: var(--fg); } // #hash-in-url is ignored: id=#a')).toHaveLength(0);
    expect(findColourLiterals('<a href="#experience">')).toHaveLength(0);
  });

  it('appear only in tokens.css (and the tests that pin its values)', () => {
    const offenders: string[] = [];
    for (const dir of DIRS) {
      for (const path of files(join(ROOT, dir))) {
        const rel = relative(ROOT, path).split(sep).join('/');
        if (!EXTENSIONS.test(rel) || ALLOWED.has(rel)) continue;
        for (const hit of findColourLiterals(readFileSync(path, 'utf8'))) offenders.push(`${rel}:${hit}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
