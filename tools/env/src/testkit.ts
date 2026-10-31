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

const SECTIONS = ['function-runtime', 'web-build', 'ops-tools', 'local-dev', 'ci-only'];

/** A valid template: every section present; `extra[section]` adds lines to it. */
export function template(extra: Record<string, string> = {}): string {
  return SECTIONS.map((id) => `# [[section: ${id}]]\n# ${id} header\n${extra[id] ?? ''}`).join('\n');
}

export const FN_VARS = `# SECRET_KEY (required, secret): the key.
# SECRET_KEY=placeholder-key
# SALT (required, secret): the salt.
# SALT=placeholder-salt
# ORIGINS_LIST (required, public): origins.
ORIGINS_LIST=http://localhost:5173
# PATTERN (optional, public): pattern.
# PATTERN=^x$
`;
