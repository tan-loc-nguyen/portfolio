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

const TITLES: Record<string, string> = {
  'function-runtime': 'FUNCTION RUNTIME', 'web-build': 'WEB BUILD', 'ci-cd': 'CI/CD', 'local-only': 'LOCAL ONLY',
};
const RULE = '# ==========================================';

/** A valid template: every section present; `extra[id]` adds lines to it. */
export function template(extra: Record<string, string> = {}): string {
  return Object.entries(TITLES).map(([id, title]) => `${RULE}\n# ${title}\n# comment\n${RULE}\n${extra[id] ?? ''}`).join('\n');
}

export const FN_VARS = `SECRET_KEY=
SALT=
ORIGINS_LIST=http://localhost:5173
# PATTERN=
`;
