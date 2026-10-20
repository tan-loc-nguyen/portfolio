// Test helpers: read the real tokens.css so tests check what ships, not a copy.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TOKENS_PATH = fileURLToPath(new URL('../app/theme/tokens.css', import.meta.url));

export type TokenMap = Record<string, string>;
export type ThemeName = 'light' | 'dark';

function declarations(block: string): TokenMap {
  const out: TokenMap = {};
  for (const m of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim().replace(/\s+/g, ' ');
  return out;
}

/** Strips comments, then returns the declarations of the first rule whose selector list matches `selector`. */
function ruleBody(css: string, selector: RegExp, within = css): string {
  const clean = within.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (selector.test(m[1]!)) return m[2]!;
  throw new Error(`no rule matches ${selector}`);
}

export function readTokens(css = readFileSync(TOKENS_PATH, 'utf8')): { light: TokenMap; dark: TokenMap; root: TokenMap } {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  // :root,[data-theme=light] block (first), [data-theme=dark] block, and the plain :root block with --px and motion.
  const light = declarations(ruleBody(clean, /\[data-theme='light'\]/));
  const dark = declarations(ruleBody(clean, /^\s*\[data-theme='dark'\]\s*$/));
  const root = declarations(ruleBody(clean, /^\s*:root\s*$/));
  return { light, dark, root };
}

/** Resolves `var(--x)` references against the same theme map. */
export function resolve(map: TokenMap, name: string): string {
  let value = map[name];
  for (let i = 0; i < 5 && value !== undefined; i++) {
    const ref = /^var\((--[\w-]+)\)$/.exec(value);
    if (!ref) return value;
    value = map[ref[1]!];
  }
  if (value === undefined) throw new Error(`unknown token ${name}`);
  return value;
}

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** The form `getComputedStyle` reports, e.g. `rgb(253, 246, 227)`. */
export function toComputedRgb(hex: string): string {
  return `rgb(${hexToRgb(hex).join(', ')})`;
}

function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio between two #rrggbb colours (1..21). */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
