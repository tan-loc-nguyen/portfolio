import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** A throwaway repo root with the given files (repo-relative path -> content). */
export function fakeRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'env-tools-'));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

/** A template with the given variable lines. */
export function template(vars = ''): string {
  return `# header comment\n${vars}`;
}
