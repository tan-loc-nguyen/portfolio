import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'build', 'build-showcase', 'dist', 'local', '.superpowers', '.playwright-mcp', 'test-results',
  'playwright-report', '.react-router', 'corpus.local', 'e2e', '.temp', '.branches',
]);
const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const TESTS = /\.(test|spec)\.(ts|tsx|mts|cts|js|mjs|cjs)$/;

/** Code files that count as source (not tests, e2e or this tool). */
export function sourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const rel = relative(root, path).split(sep).join('/');
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || rel === 'tools/env') continue;
        walk(path);
      } else if (entry.isFile() && CODE.test(entry.name) && !TESTS.test(entry.name)) {
        out.push(rel);
      }
    }
  };
  walk(root);
  return out.sort();
}

const NAME = '([A-Z][A-Z0-9_]*)';
/** Literal-name reads. */
const ACCESSORS: RegExp[] = [
  new RegExp(String.raw`process\.env\.${NAME}`, 'g'),
  new RegExp(String.raw`process\.env\[\s*['"]${NAME}['"]\s*\]`, 'g'),
  new RegExp(String.raw`import\.meta\.env\.${NAME}`, 'g'),
  new RegExp(String.raw`Deno\.env\.get\(\s*['"]${NAME}['"]`, 'g'),
  new RegExp(String.raw`\bgetEnv\(\s*['"]${NAME}['"]`, 'g'),
  new RegExp(String.raw`\bnonEmpty\(\s*getEnv\s*,\s*['"]${NAME}['"]`, 'g'),
  new RegExp(String.raw`\benv\[\s*['"]${NAME}['"]\s*\]`, 'g'),
];

type Usage = { names: Map<string, string[]>; text: string };

/** name -> files that read it, plus all text. */
export function scanUsage(root: string, files: string[]): Usage {
  const names = new Map<string, string[]>();
  const chunks: string[] = [];
  for (const file of files) {
    const content = readFileSync(join(root, file), 'utf8');
    chunks.push(content);
    for (const re of ACCESSORS) {
      for (const match of content.matchAll(re)) {
        const name = match[1] as string;
        const list = names.get(name) ?? [];
        if (!list.includes(file)) list.push(file);
        names.set(name, list);
      }
    }
  }
  return { names, text: chunks.join('\n') };
}

/** Whole-word match. */
export function mentions(usage: Usage, name: string): boolean {
  return new RegExp(String.raw`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(usage.text);
}
