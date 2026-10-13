import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXTURE_DIR, activeRowsToDocs, loadFixtures } from './sources';

describe('loadFixtures', () => {
  it('parses the fixture corpus and labels it fixtures:<sha256 of the files content>', async () => {
    const a = await loadFixtures(FIXTURE_DIR);
    expect(a.docs.map((d) => d.slug)).toEqual(['experience-acme', 'experience-globex', 'how-i-work', 'profile', 'project-wishlists', 'skills']);
    expect(a.contentHashOrFixture).toMatch(/^fixtures:[0-9a-f]{64}$/);
    expect((await loadFixtures(FIXTURE_DIR)).contentHashOrFixture).toBe(a.contentHashOrFixture);
  });

  it('the label changes when a file changes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fx-'));
    const base = await loadFixtures(FIXTURE_DIR);
    // copy by re-reading: only the label matters, so a tiny valid doc is enough
    writeFileSync(join(dir, 'how-i-work.md'), '---\ntype: how-i-work\ntitle: How\n---\nBody one.\n');
    const one = await loadFixtures(dir);
    writeFileSync(join(dir, 'how-i-work.md'), '---\ntype: how-i-work\ntitle: How\n---\nBody two.\n');
    const two = await loadFixtures(dir);
    expect(one.contentHashOrFixture).not.toBe(two.contentHashOrFixture);
    expect(one.contentHashOrFixture).not.toBe(base.contentHashOrFixture);
  });
});

describe('activeRowsToDocs', () => {
  const toRows = async () =>
    (await loadFixtures(FIXTURE_DIR)).docs.map((d) => ({ version_id: 'v1', content_hash: 'h1', ...d }));

  it('maps view rows to CorpusDoc and takes the hash from the view', async () => {
    const fixtures = await loadFixtures(FIXTURE_DIR);
    const r = activeRowsToDocs(await toRows());
    expect(r.contentHashOrFixture).toBe('h1');
    expect(r.docs).toEqual(fixtures.docs);
  });

  it('refuses an empty view (no active corpus), a missing hash and an invalid corpus', async () => {
    const rows = await toRows();
    expect(() => activeRowsToDocs([])).toThrow(/no active corpus/);
    expect(() => activeRowsToDocs(rows.map((r) => ({ ...r, content_hash: null })))).toThrow(/content_hash/);
    expect(() => activeRowsToDocs(rows.filter((r) => r.type !== 'profile'))).toThrow(/not a valid corpus/);
  });
});
