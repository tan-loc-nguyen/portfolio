// Build-time only (scripts/icons.ts and tests): never imported by the app, so it stays out of the bundle.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type IconSource = 'lib' | 'custom';
export type IconConfig = { lib: readonly string[]; custom: readonly string[] };
/** Returns the SVG text of an icon, or undefined when there is no such file. */
export type ReadIcon = (source: IconSource, name: string) => string | undefined;

const NOTE = 'Pixel icons from pixelarticons (c) Gerrit Halfmann, MIT, https://github.com/halfmage/pixelarticons; the custom icons follow its 24x24 grid.';

const NAME = /^[a-z][a-z0-9-]*$/;
const COMMANDS_ARGS: Record<string, number> = { M: 2, m: 2, H: 1, h: 1, V: 1, v: 1, Z: 0, z: 0 };

/** The problems with one config (empty = valid); sources are checked separately by buildSprite. */
export function configProblems(config: IconConfig): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const [source, names] of [['lib', config.lib], ['custom', config.custom]] as const) {
    for (const name of names) {
      if (!NAME.test(name)) problems.push(`${source} icon "${name}": the name must be lowercase letters, digits and dashes`);
      else if (seen.has(name)) problems.push(`icon "${name}" is listed twice`);
      seen.add(name);
    }
  }
  return problems;
}

function tags(svg: string): string[] {
  return [...svg.matchAll(/<\/?([a-zA-Z][\w:-]*)/g)].map((m) => m[0]!);
}

function attrs(tag: string): Record<string, string> {
  return Object.fromEntries([...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]));
}

/** The path data of an icon's <path> elements; also the `viewBox`. Problems when the file is not a plain path icon. */
function parseIcon(svg: string): { viewBox: string; paths: string[]; problems: string[]; pathAttrs: Record<string, string>[]; rootAttrs: Record<string, string>; tagNames: string[] } {
  const root = /<svg\b[^>]*>/.exec(svg)?.[0] ?? '';
  const rootAttrs = attrs(root);
  const pathTags = [...svg.matchAll(/<path\b[^>]*>/g)].map((m) => m[0]);
  const pathAttrs = pathTags.map(attrs);
  const problems: string[] = [];
  if (!root) problems.push('no <svg> element');
  const tagNames = tags(svg);
  return { viewBox: rootAttrs['viewBox'] ?? '', paths: pathAttrs.map((a) => a['d'] ?? ''), problems, pathAttrs, rootAttrs, tagNames };
}

/** Why a path string is not "rectilinear, integer, in the box" (empty = fine). Commands M m H h V v Z z only. */
export function pathProblems(d: string, size: number): string[] {
  const problems: string[] = [];
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let first = true;
  const bad = (msg: string) => {
    if (!problems.includes(msg)) problems.push(msg);
  };
  const check = () => {
    if (x < 0 || x > size || y < 0 || y > size) bad(`a point (${x},${y}) is outside 0..${size}`);
  };
  const tokens = d.replace(/,/g, ' ').match(/[A-Za-z]|-?\d+(?:\.\d+)?|[^\sA-Za-z\d-]+|-/g) ?? [];
  let i = 0;
  while (i < tokens.length) {
    const cmd = tokens[i++]!;
    const argc = COMMANDS_ARGS[cmd];
    if (argc === undefined) {
      bad(/^[A-Za-z]$/.test(cmd) ? `command "${cmd}" is not allowed (only M m H h V v Z z: no curves, no diagonals)` : `unexpected "${cmd}" in the path data`);
      continue;
    }
    if (first && cmd !== 'M') bad('the path must start with an absolute M');
    first = false;
    const args: number[] = [];
    for (let k = 0; k < argc; k++) {
      const t = tokens[i];
      if (t === undefined || !/^-?\d+(?:\.\d+)?$/.test(t)) {
        bad(`command "${cmd}" needs ${argc} number${argc === 1 ? '' : 's'}`);
        break;
      }
      if (!/^-?\d+$/.test(t)) bad(`"${t}" is not an integer`);
      args.push(Number(t));
      i++;
    }
    if (tokens[i] !== undefined && /^-?\d/.test(tokens[i]!)) bad(`command "${cmd}" has more numbers than it takes: repeat the letter for each segment`);
    if (args.length < argc) continue;
    if (cmd === 'M') [x, y] = [args[0]!, args[1]!];
    else if (cmd === 'm') [x, y] = [x + args[0]!, y + args[1]!];
    else if (cmd === 'H') x = args[0]!;
    else if (cmd === 'h') x += args[0]!;
    else if (cmd === 'V') y = args[0]!;
    else if (cmd === 'v') y += args[0]!;
    if (cmd === 'M' || cmd === 'm') [startX, startY] = [x, y];
    if (cmd === 'Z' || cmd === 'z') [x, y] = [startX, startY];
    check();
  }
  return problems;
}

/** The custom-icon rules: 24x24 box, one rectilinear integer <path>, no colour, stroke, transform or style. Empty = fine. */
export function lintCustomIcon(svg: string): string[] {
  const { viewBox, paths, pathAttrs, rootAttrs, tagNames, problems } = parseIcon(svg);
  if (viewBox !== '0 0 24 24') problems.push(`viewBox must be exactly "0 0 24 24" (is "${viewBox}")`);
  if (paths.length !== 1) problems.push(`exactly one <path> is required (found ${paths.length})`);
  const others = new Set(tagNames.filter((t) => t !== '<svg' && t !== '</svg' && t !== '<path'));
  for (const t of others) problems.push(`only <svg> and one <path> are allowed (found ${t}>)`);
  for (const [where, a] of [['svg', rootAttrs], ...pathAttrs.map((p) => ['path', p] as const)] as const) {
    for (const name of Object.keys(a)) {
      if (name === 'style' || name === 'transform' || name.startsWith('stroke')) problems.push(`<${where}> must not have ${name}`);
    }
    if (a['fill'] !== undefined && a['fill'] !== 'currentColor' && a['fill'] !== 'none') problems.push(`<${where}> fill must be currentColor or none (is "${a['fill']}")`);
    if (where === 'path') for (const name of Object.keys(a)) if (!['d', 'fill'].includes(name)) problems.push(`<path> must not have ${name}`);
  }
  if (paths[0] !== undefined) problems.push(...pathProblems(paths[0], 24));
  return problems;
}

function libProblems(svg: string): string[] {
  const { viewBox, paths, pathAttrs, tagNames, problems } = parseIcon(svg);
  if (viewBox !== '0 0 24 24') problems.push(`viewBox must be "0 0 24 24" (is "${viewBox}")`);
  if (paths.length === 0 || paths.some((d) => d === '')) problems.push('it needs <path d> elements');
  if (tagNames.some((t) => t !== '<svg' && t !== '</svg' && t !== '<path')) problems.push('only <svg> and <path> are supported');
  if (pathAttrs.some((a) => Object.keys(a).some((n) => n !== 'd'))) problems.push('a <path> has attributes besides d');
  return problems;
}

const symbol = (name: string, svg: string) => {
  const { viewBox, paths } = parseIcon(svg);
  return `<symbol id="${name}" viewBox="${viewBox}">${paths.map((d) => `<path d="${d.replace(/\s+/g, ' ').trim()}"/>`).join('')}</symbol>`;
};

/** The sprite text, or throws with every problem found (config, missing file, lint). Order = config order, lib first. */
export function buildSprite(config: IconConfig, read: ReadIcon): string {
  const problems = configProblems(config);
  const symbols: string[] = [];
  for (const [source, names] of [['lib', config.lib], ['custom', config.custom]] as const) {
    for (const name of names) {
      const svg = read(source, name);
      if (svg === undefined) {
        problems.push(`${source} icon "${name}": file not found`);
        continue;
      }
      const found = source === 'lib' ? libProblems(svg) : lintCustomIcon(svg);
      problems.push(...found.map((p) => `${source} icon "${name}": ${p}`));
      symbols.push(symbol(name, svg));
    }
  }
  if (problems.length > 0) throw new Error(`The icon sprite cannot be built:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  const custom = config.custom.length > 0 ? ` Custom icons drawn for this site: ${config.custom.join(', ')}.` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!-- ${NOTE}${custom} Generated by \`pnpm icons\`: do not edit. -->\n<svg xmlns="http://www.w3.org/2000/svg">\n${symbols.join('\n')}\n</svg>\n`;
}

/** Reads icon sources from disk; `webDir` is apps/web. */
export function fileReader(webDir: string): ReadIcon {
  return (source, name) => {
    const file = source === 'lib' ? join(webDir, 'node_modules/pixelarticons/svg', `${name}.svg`) : join(webDir, 'app/ui/icons/custom', `${name}.svg`);
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  };
}
