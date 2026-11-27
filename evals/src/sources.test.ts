import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { layout } from '@portfolio/content-tools';
import { EXAMPLE_CORPUS_DIR, activeRowsToDocs, caseDirsFor, loadCorpusDir, loadSource } from './sources';

describe('loadCorpusDir', () => {
  it('parses the example corpus and labels it example:<sha256 of the files content>', async () => {
    const a = await loadCorpusDir(EXAMPLE_CORPUS_DIR, 'example');
    expect(a.docs.map((d) => d.slug)).toEqual(['experience-acme', 'experience-globex', 'how-i-work', 'profile', 'project-wishlists', 'skills']);
    expect(a.contentHashOrFixture).toMatch(/^example:[0-9a-f]{64}$/);
    expect((await loadCorpusDir(EXAMPLE_CORPUS_DIR, 'example')).contentHashOrFixture).toBe(a.contentHashOrFixture);
  });

  it('the label changes when a file changes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fx-'));
    const base = await loadCorpusDir(EXAMPLE_CORPUS_DIR, 'example');
    // copy by re-reading: only the label matters, so a tiny valid doc is enough
    writeFileSync(join(dir, 'how-i-work.md'), '---\ntype: how-i-work\ntitle: How\n---\nBody one.\n');
    const one = await loadCorpusDir(dir, 'personal');
    writeFileSync(join(dir, 'how-i-work.md'), '---\ntype: how-i-work\ntitle: How\n---\nBody two.\n');
    const two = await loadCorpusDir(dir, 'personal');
    expect(one.contentHashOrFixture).not.toBe(two.contentHashOrFixture);
    expect(one.contentHashOrFixture).not.toBe(base.contentHashOrFixture);
  });
});

describe('personal and example sources', () => {
  it('a personal corpus label says so, and a missing directory fails with the cp hint', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'px-'));
    writeFileSync(join(dir, 'how-i-work.md'), '---\ntype: how-i-work\ntitle: How\n---\nBody.\n');
    expect((await loadCorpusDir(dir, 'personal')).contentHashOrFixture).toMatch(/^personal:[0-9a-f]{64}$/);
    await expect(loadCorpusDir(join(dir, 'nope'), 'personal')).rejects.toThrow(/cp -r data\/example data\/personal/);
  });

  it('the example source reads data/example/corpus', async () => {
    expect((await loadSource({ kind: 'example' }, {})).docs.map((d) => d.slug)).toContain('profile');
  });

  it('the example cases are the generic ones plus data/example/checks', () => {
    const dirs = caseDirsFor({ kind: 'example' });
    expect(dirs[0]).toMatch(/content[/\\]assistant[/\\]checks$/);
    expect(dirs[1]).toMatch(/data[/\\]example[/\\]checks$/);
  });
});

describe('caseDirsFor with --evals pick (the checks of data/personal are optional)', () => {
  const rootWith = (checks?: string[]) => {
    const root = mkdtempSync(join(tmpdir(), 'cd-'));
    if (checks !== undefined) {
      mkdirSync(join(root, 'data/personal/checks'), { recursive: true });
      for (const name of checks) writeFileSync(join(root, 'data/personal/checks', name), '- id: a\n');
    }
    return layout(root);
  };

  it('uses the generic cases alone when the directory is missing or holds no case file, as `content:check` does', () => {
    for (const l of [rootWith(), rootWith([]), rootWith(['notes.txt'])]) expect(caseDirsFor({ kind: 'active' }, { ownOptional: true, layout: l })).toEqual([l.genericChecks]);
  });

  it('adds the own cases once there is a case file', () => {
    const l = rootWith(['mine.yaml']);
    expect(caseDirsFor({ kind: 'active' }, { ownOptional: true, layout: l })).toEqual([l.genericChecks, join(l.personal, 'checks')]);
  });
});

describe('the active source', () => {
  it('needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, and names the missing ones', async () => {
    await expect(loadSource({ kind: 'active' }, {})).rejects.toThrow('SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY');
    await expect(loadSource({ kind: 'active' }, { SUPABASE_URL: 'http://127.0.0.1:1' })).rejects.toThrow('SUPABASE_SERVICE_ROLE_KEY');
  });
});

describe('activeRowsToDocs', () => {
  const toRows = async () =>
    (await loadCorpusDir(EXAMPLE_CORPUS_DIR, 'example')).docs.map((d) => ({ version_id: 'v1', content_hash: 'h1', ...d }));

  it('maps view rows to CorpusDoc and takes the hash from the view', async () => {
    const fixtures = await loadCorpusDir(EXAMPLE_CORPUS_DIR, 'example');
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
