import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

/** Initial JavaScript budget, gzipped (plan: Global Constraints). */
export const BUDGET_BYTES = 130 * 1024;

/** The JS files the prerendered page loads up front: modulepreload links plus the files its module script imports. */
export function collectScriptPaths(html: string): string[] {
  const found = new Set<string>();
  for (const m of html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g)) found.add(m[1]!);
  for (const m of html.matchAll(/<link[^>]*href="([^"]+)"[^>]*rel="modulepreload"/g)) found.add(m[1]!);
  for (const block of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
    const attrs = block[1] ?? '';
    if (!/type="module"/.test(attrs)) continue;
    const src = /src="([^"]+)"/.exec(attrs);
    if (src) found.add(src[1]!);
    for (const m of (block[2] ?? '').matchAll(/["'`](\/[^"'`\s]+?\.js)["'`]/g)) found.add(m[1]!);
  }
  return [...found].filter((p) => p.startsWith('/') && p.endsWith('.js')).sort();
}

export type SizeReport = { files: { path: string; gzipBytes: number }[]; totalBytes: number; budgetBytes: number; ok: boolean };

export function measure(clientDir: string, budgetBytes = BUDGET_BYTES): SizeReport {
  const html = readFileSync(join(clientDir, 'index.html'), 'utf8');
  const files = collectScriptPaths(html).map((path) => ({
    path,
    gzipBytes: gzipSync(readFileSync(join(clientDir, path))).length,
  }));
  const totalBytes = files.reduce((sum, f) => sum + f.gzipBytes, 0);
  return { files, totalBytes, budgetBytes, ok: files.length > 0 && totalBytes <= budgetBytes };
}

/** The JS the page does NOT load up front (lazy chunks such as the chat, Task 8.2): reported, never part of the budget. */
export function measureLazy(clientDir: string, initialPaths: string[]): { path: string; gzipBytes: number }[] {
  const initial = new Set(initialPaths);
  const assets = join(clientDir, 'assets');
  if (!existsSync(assets)) return [];
  return readdirSync(assets)
    .filter((name) => name.endsWith('.js') && !initial.has(`/assets/${name}`))
    .sort()
    .map((name) => ({ path: `/assets/${name}`, gzipBytes: gzipSync(readFileSync(join(assets, name))).length }));
}
