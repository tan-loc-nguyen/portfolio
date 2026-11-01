import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LAYOUT, layout } from './layout.ts';

/** A temp repo root holding copies of the committed content/ and data/example (and data/personal when asked, a copy of the example). */
export function tempRoot(opts: { personal?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'content-'));
  cpSync(LAYOUT.content, join(root, 'content'), { recursive: true });
  cpSync(LAYOUT.example, join(root, 'data/example'), { recursive: true });
  if (opts.personal) cpSync(LAYOUT.example, join(root, 'data/personal'), { recursive: true });
  return { root, l: layout(root), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
