// `npm run portfolio` must start on a fresh clone: nothing content:build generates may be loaded at once.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = import.meta.dirname;
// `import type` and `export type` are erased; `import()` is on demand
const STATIC = /^\s*(?:import|export)(?!\s+type\b)(?:[^'";]*?\sfrom)?\s*['"]([^'"]+)['"]/gm;

function resolveSpecifier(specifier: string, from: string): string | null {
  if (specifier.startsWith('.')) {
    const base = resolve(dirname(from), specifier);
    return [base, `${base}.ts`, join(base, 'index.ts')].find((path) => path.endsWith('.ts') && existsSync(path)) ?? base;
  }
  if (!specifier.startsWith('@portfolio/')) return null;
  const [scope, name, ...rest] = specifier.split('/');
  const manifest = createRequire(from).resolve.paths(specifier)!.map((dir) => join(dir, `${scope}/${name}`, 'package.json')).find((path) => existsSync(path))!;
  const exported = (JSON.parse(readFileSync(manifest, 'utf8')) as { exports: Record<string, string> }).exports[rest.length ? `./${rest.join('/')}` : '.']!;
  return resolve(dirname(realpathSync(manifest)), exported);
}

function staticGraph(entry: string): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith('.ts') || !existsSync(file)) continue;
    for (const [, specifier = ''] of readFileSync(file, 'utf8').matchAll(STATIC)) {
      const next = resolveSpecifier(specifier, file);
      if (next) queue.push(next);
    }
  }
  return [...seen];
}

describe('what `npm run portfolio` loads at once', () => {
  const graph = staticGraph(join(SRC, 'index.ts'));

  it('follows the workspace packages', () => {
    expect(graph.some((file) => file.endsWith(join('tools', 'corpus', 'src', 'db.ts')))).toBe(true);
    expect(graph.some((file) => file.endsWith(join('tools', 'platform', 'src', 'run.ts')))).toBe(true);
  });

  it('includes nothing that content:build generates', () => {
    expect(graph.filter((file) => file.split(/[\\/]/).includes('generated'))).toEqual([]);
  });
});
