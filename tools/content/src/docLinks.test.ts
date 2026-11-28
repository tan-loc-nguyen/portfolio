// Pointers into the docs must resolve: relative links in the README files and the guides, and `guides/<file>.md#<heading>` in any tracked file.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT as root } from './layout.ts';

// tracked and new files only: git-ignored ones (env files, data/personal, docs/) are never read
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter((file) => /\.(md|ts|tsx|mjs|yml|yaml|json|sql|sh|ps1)$/.test(file) && existsSync(join(root, file)));
const read = (file: string) => readFileSync(join(root, file), 'utf8');

/** The anchors GitHub gives the headings of a markdown file (fenced code left out). */
function anchors(file: string): Set<string> {
  const prose = read(file).replace(/^```[\s\S]*?^```/gm, '');
  return new Set([...prose.matchAll(/^#{1,6} +(.+)$/gm)].map((m) => m[1]!.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-')));
}

function broken(from: string, target: string): string | null {
  const [path, anchor] = target.split('#') as [string, string | undefined];
  const file = path === '' ? from : posix.normalize(posix.join(posix.dirname(from), path));
  if (!existsSync(join(root, file))) return `${from}: ${target} (no such file)`;
  if (anchor !== undefined && anchor !== '' && !anchors(file).has(anchor)) return `${from}: ${target} (no such heading in ${file})`;
  return null;
}

const DOCS = files.filter((file) => /(^|\/)README\.md$/.test(file) || /^guides\/[^/]+\.md$/.test(file));

describe('pointers into the docs', () => {
  it('the front page links every guide', () => {
    const guides = DOCS.filter((file) => file.startsWith('guides/'));
    expect(guides.length).toBeGreaterThan(0);
    for (const guide of guides) expect(read('README.md')).toContain(`](${guide})`);
  });

  it('every relative link in a README or a guide resolves, heading included', () => {
    const bad = DOCS.flatMap((doc) =>
      [...read(doc).matchAll(/\]\(([^)\s]+)\)/g)]
        .map((m) => m[1]!)
        .filter((target) => !/^[a-z][a-z0-9+.-]*:/i.test(target))
        .map((target) => broken(doc, target)),
    ).filter((line) => line !== null);
    expect(bad).toEqual([]);
  });

  it('every `guides/<file>.md#<heading>` named in a tracked file exists', () => {
    const pointers = files
      .filter((file) => !DOCS.includes(file) && file !== 'pnpm-lock.yaml')
      .flatMap((file) => [...read(file).matchAll(/guides\/[\w-]+\.md(?:#[\w-]+)?/g)].map((m) => ({ file, target: m[0] })));
    expect(pointers.map((p) => p.file)).toEqual(expect.arrayContaining(['.github/workflows/deploy.yml', 'supabase/functions/chat/integration/seed-local.ts']));
    expect(pointers.map((p) => broken('README.md', p.target)?.replace('README.md', p.file) ?? null).filter((line) => line !== null)).toEqual([]);
  });

  it('nothing names a section of the root README that moved into a guide', () => {
    const stale = files.filter((file) => file !== 'pnpm-lock.yaml' && !file.endsWith('docLinks.test.ts') && /README, (CI\/CD|")|in the root README|the root README, "/.test(read(file)));
    expect(stale).toEqual([]);
  });
});
