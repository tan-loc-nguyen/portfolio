import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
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

/** False on a Windows account without Developer Mode, where making a symlink is not permitted. */
export const canSymlink = ((): boolean => {
  const dir = mkdtempSync(join(tmpdir(), 'env-link-'));
  try {
    symlinkSync(join(dir, 'target'), join(dir, 'link'));
    return true;
  } catch {
    return false;
  }
})();

/** A template with the given variable lines. */
export function template(vars = ''): string {
  return `# header comment\n${vars}`;
}
