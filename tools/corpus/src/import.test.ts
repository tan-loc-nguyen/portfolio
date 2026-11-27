import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCorpusDir } from '@portfolio/shared/node';
import { validateCorpus } from '@portfolio/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeCorpusDb } from './fake-db';
import { CorpusImportError, assertImportAllowed, importCorpus, isLocalUrl } from './import';

const FIXTURES = fileURLToPath(new URL('../../../data/example/corpus', import.meta.url));

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'corpus-import-'));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function copyFixtures(): Promise<string> {
  const dir = join(tmp, 'corpus');
  await cp(FIXTURES, dir, { recursive: true });
  return dir;
}

describe('fixtures (D29)', () => {
  it('contains the 6 planned docs, validates, and is clearly fictional', async () => {
    const docs = await parseCorpusDir(FIXTURES);
    expect(docs.map((d) => d.slug)).toEqual([
      'experience-acme',
      'experience-globex',
      'how-i-work',
      'profile',
      'project-wishlists',
      'skills',
    ]);
    expect(validateCorpus(docs)).toEqual({ ok: true });
    const profile = docs.find((d) => d.slug === 'profile');
    expect(profile?.frontmatter).toMatchObject({ name: 'Alex Example', email: 'alex@example.com' });
  });

  it('mentions leading the Wishlists migration and never mentions Google (trap-case foundation)', async () => {
    const files = (await readdir(FIXTURES)).filter((f) => f.endsWith('.md'));
    const text = (await Promise.all(files.map((f) => readFile(join(FIXTURES, f), 'utf8')))).join('\n');
    expect(text).toMatch(/led the Wishlists migration/i);
    expect(text).not.toMatch(/google/i);
  });
});

describe('importCorpus', () => {
  it('creates one draft with the 6 fixture docs and returns the content hash read from the database', async () => {
    const db = new FakeCorpusDb();
    const { versionId, contentHash } = await importCorpus(FIXTURES, db, 'fixtures');
    expect(db.versions.size).toBe(1);
    const version = await db.getVersion(versionId);
    expect(version.status).toBe('draft');
    expect(db.versions.get(versionId)?.note).toBe('fixtures');
    expect(await db.getDocs(versionId)).toHaveLength(6);
    // the fake's hash has a "db:" prefix no TypeScript code would produce: proves it is read, not recomputed
    expect(contentHash).toBe(version.content_hash);
    expect(contentHash.startsWith('db:')).toBe(true);
  });

  it('throws listing every bad file and creates nothing when frontmatter is invalid', async () => {
    const dir = await copyFixtures();
    await writeFile(join(dir, 'broken-one.md'), '---\ntype: experience\ntitle: X\n---\nbody\n');
    await writeFile(join(dir, 'broken-two.md'), '---\ntype: wishlist\ntitle: Y\n---\nbody\n');
    await writeFile(join(dir, 'no-frontmatter.md'), 'just text\n');
    const db = new FakeCorpusDb();

    const error = await importCorpus(dir, db, 'n').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CorpusImportError);
    const { errors, message } = error as CorpusImportError;
    expect(errors.map((e) => e.slug).sort()).toEqual(expect.arrayContaining(['broken-one', 'broken-two', 'no-frontmatter']));
    expect(message).toContain('broken-one');
    expect(message).toContain('company: ');
    expect(message).toContain("unknown type 'wishlist'");
    expect(message).toContain('missing frontmatter');
    expect(db.versions.size).toBe(0);
  });

  it('throws listing cross-document problems (duplicate anchors, missing profile) and creates nothing', async () => {
    const dir = await copyFixtures();
    await rm(join(dir, 'profile.md'));
    const globex = await readFile(join(dir, 'experience-globex.md'), 'utf8');
    await writeFile(join(dir, 'experience-globex.md'), globex.replace('anchor: experience-globex', 'anchor: experience-acme'));
    const db = new FakeCorpusDb();

    const error = (await importCorpus(dir, db, 'n').catch((e: unknown) => e)) as CorpusImportError;
    expect(error).toBeInstanceOf(CorpusImportError);
    expect(error.message).toContain("duplicate anchor 'experience-acme'");
    expect(error.message).toContain('exactly one profile');
    expect(error.errors.length).toBeGreaterThanOrEqual(3);
    expect(db.versions.size).toBe(0);
  });

  it('runs the before-write hook after validation and before any write; a throwing hook creates nothing', async () => {
    const db = new FakeCorpusDb();
    let seen = 0;
    await expect(
      importCorpus(FIXTURES, db, 'n', (docs) => {
        seen = docs.length;
        throw new Error('refused');
      }),
    ).rejects.toThrow('refused');
    expect(seen).toBe(6);
    expect(db.versions.size).toBe(0);
  });

  it('deletes the draft when inserting documents fails', async () => {
    const db = new FakeCorpusDb();
    db.failInsertDocs = new Error('boom');
    await expect(importCorpus(FIXTURES, db, 'n')).rejects.toThrow(/boom.*draft was removed/s);
    expect(db.versions.size).toBe(0);
  });

  it('reports the draft id when the draft cannot be removed either', async () => {
    const db = new FakeCorpusDb();
    db.failInsertDocs = new Error('boom');
    db.failDeleteDraft = new Error('nope');
    const error = (await importCorpus(FIXTURES, db, 'n').catch((e: unknown) => e)) as Error;
    const [id] = [...db.versions.keys()];
    expect(db.versions.size).toBe(1);
    expect(error.message).toContain('boom');
    expect(error.message).toContain('nope');
    expect(error.message).toContain(id);
  });
});

describe('isLocalUrl', () => {
  it.each(['http://127.0.0.1:54321', 'http://localhost:54321', 'http://[::1]:54321', 'http://LOCALHOST'])('%s is local', (url) => {
    expect(isLocalUrl(url)).toBe(true);
  });
  it.each(['https://abcd.supabase.co', 'https://localhost.evil.com', 'http://127.0.0.1.evil.com', '', 'not a url', undefined])(
    '%s is not local',
    (url) => {
      expect(isLocalUrl(url)).toBe(false);
    },
  );
});

describe('assertImportAllowed (fixtures never reach production, D29)', () => {
  const fixtureDocs = () => parseCorpusDir(FIXTURES);
  const PROD = 'https://abcd.supabase.co';
  const LOCAL = 'http://127.0.0.1:54321';

  it('refuses the fixtures directory against a non-local URL', async () => {
    const docs = await fixtureDocs();
    expect(() => assertImportAllowed(FIXTURES, docs, PROD)).toThrow(/non-local.*data\/example/is);
    expect(() => assertImportAllowed('data/example/corpus', [], PROD)).toThrow(/data\/example/i);
    expect(() => assertImportAllowed('/x/data/example', [], PROD)).toThrow(/data\/example/i);
  });

  it('refuses any directory whose profile email is on example.com, even when copied elsewhere', async () => {
    const docs = await fixtureDocs();
    expect(() => assertImportAllowed('/home/me/corpus.local', docs, PROD)).toThrow(/example\.com/);
  });

  it('the refusal names --target local, not an environment variable the CLI no longer reads', async () => {
    const docs = await fixtureDocs();
    expect(() => assertImportAllowed(FIXTURES, docs, PROD)).toThrow(/--target local/);
    expect(() => assertImportAllowed(FIXTURES, docs, PROD)).not.toThrow(/SUPABASE_URL/);
  });

  it('refuses when SUPABASE_URL is missing or unparseable (cannot prove it is local)', async () => {
    const docs = await fixtureDocs();
    expect(() => assertImportAllowed(FIXTURES, docs, undefined)).toThrow();
    expect(() => assertImportAllowed(FIXTURES, docs, 'garbage')).toThrow();
  });

  it('allows fixtures against a local URL and real content against anything', async () => {
    const docs = await fixtureDocs();
    expect(() => assertImportAllowed(FIXTURES, docs, LOCAL)).not.toThrow();
    const real = docs.map((d) =>
      d.frontmatter.type === 'profile' ? { ...d, frontmatter: { ...d.frontmatter, email: 'me@my-domain.dev' } } : d,
    );
    expect(() => assertImportAllowed('/home/me/corpus.local', real, PROD)).not.toThrow();
  });
});
