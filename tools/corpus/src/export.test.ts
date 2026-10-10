import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exportCorpus } from './export';
import { FakeCorpusDb } from './fake-db';
import { importCorpus } from './import';

const FIXTURES = fileURLToPath(new URL('../../../evals/fixtures/corpus', import.meta.url));

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'corpus-export-'));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function roundTrip(dir: string) {
  const db = new FakeCorpusDb();
  const first = await importCorpus(dir, db, 'first');
  const out = join(tmp, 'out');
  await exportCorpus(first.versionId, db, out);
  const second = await importCorpus(out, db, 'second');
  return { db, first, second, out };
}

describe('exportCorpus', () => {
  it('writes one <slug>.md per doc and re-imports to identical docs (fixtures)', async () => {
    const { db, first, second, out } = await roundTrip(FIXTURES);
    expect((await readdir(out)).sort()).toEqual([
      'experience-acme.md',
      'experience-globex.md',
      'how-i-work.md',
      'profile.md',
      'project-wishlists.md',
      'skills.md',
    ]);
    expect(await db.getDocs(second.versionId)).toEqual(await db.getDocs(first.versionId));
    expect(second.contentHash).toBe(first.contentHash);
  });

  it('round-trips tricky YAML strings, multi-line text, unicode and a body containing a --- line', async () => {
    const src = join(tmp, 'src');
    await cp(FIXTURES, src, { recursive: true });
    await writeFile(
      join(src, 'profile.md'),
      `---
type: profile
title: "true"
name: "null"
tagline: "2024-01-01"
email: alex@example.com
links:
  github: https://example.com/a
  linkedin: https://example.com/b
example_questions:
  - "123"
  - "- dash: colon # hash 'q' \\"dq\\""
  - "yes"
---
Héllo wörld, 日本語 🎉

Second paragraph with a table-ish line | a | b |

---

After the rule.
    indented code line
`,
    );
    await writeFile(
      join(src, 'skills.md'),
      `---
type: skills
title: Skills
groups:
  - name: "1e3"
    items:
      - "~"
      - "line one\\nline two"
      - "  padded  "
      - "{not: a map}"
---
body
`,
    );
    const { db, first, second } = await roundTrip(src);
    const docs = await db.getDocs(first.versionId);
    const profile = docs.find((d) => d.slug === 'profile');
    expect(profile?.frontmatter).toMatchObject({ title: 'true', name: 'null', tagline: '2024-01-01' });
    expect(profile?.body).toContain('---');
    expect(await db.getDocs(second.versionId)).toEqual(docs);
    expect(second.contentHash).toBe(first.contentHash);
  });

  it('takes the slug from the file name and keeps optional project fields absent', async () => {
    const src = join(tmp, 'src');
    await cp(FIXTURES, src, { recursive: true });
    const raw = await readFile(join(src, 'project-wishlists.md'), 'utf8');
    await writeFile(join(src, 'project-wishlists.md'), raw.replace(/^url: .*\n/m, '').replace(/^repo: .*\n/m, ''));
    const { db, first, second } = await roundTrip(src);
    const doc = (await db.getDocs(second.versionId)).find((d) => d.slug === 'project-wishlists');
    expect(doc?.url).toBeNull();
    expect(doc?.frontmatter).not.toHaveProperty('url');
    expect(await db.getDocs(second.versionId)).toEqual(await db.getDocs(first.versionId));
  });

  it('refuses a slug that could escape the output directory', async () => {
    const db = new FakeCorpusDb();
    const { versionId } = await importCorpus(FIXTURES, db, 'n');
    const docs = (await db.getDocs(versionId)).map((d) => (d.slug === 'skills' ? { ...d, slug: '../escape' } : d));
    const bad = await db.createDraft('bad');
    await db.insertDocs(bad, docs);
    await expect(exportCorpus(bad, db, join(tmp, 'out'))).rejects.toThrow(/unsafe slug/);
    expect(await readdir(tmp)).not.toContain('escape.md');
  });

  it('fails clearly for an unknown version and writes nothing', async () => {
    const db = new FakeCorpusDb();
    await expect(exportCorpus('00000000-0000-4000-8000-000000000000', db, join(tmp, 'out'))).rejects.toThrow(/not found/);
    expect(await readdir(tmp)).toEqual([]);
  });
});
