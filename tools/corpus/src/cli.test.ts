import { CHAT_CONFIG } from '@portfolio/shared/chat';
import { describe, expect, it } from 'vitest';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LAYOUT, layout } from '@portfolio/content-tools';
import { CliUsageError, assertReleaseReady, parseArgs, readConfig, resolveImportDir } from './cli';

describe('parseArgs', () => {
  it('parses import with and without --note', () => {
    expect(parseArgs(['import', 'dir'])).toEqual({ command: 'import', dir: 'dir', note: '' });
    expect(parseArgs(['import', 'dir', '--note', 'fixtures'])).toEqual({ command: 'import', dir: 'dir', note: 'fixtures' });
    expect(parseArgs(['import', '--note=hello world', 'dir'])).toEqual({ command: 'import', dir: 'dir', note: 'hello world' });
  });

  it('import without a <dir> means the owner\'s data/personal/corpus (resolved later)', () => {
    expect(parseArgs(['import'])).toEqual({ command: 'import', dir: null, note: '' });
    expect(parseArgs(['import', '--note', 'x'])).toEqual({ command: 'import', dir: null, note: 'x' });
  });

  it('parses export', () => {
    expect(parseArgs(['export', 'abc', 'out'])).toEqual({ command: 'export', versionId: 'abc', outDir: 'out' });
  });

  it('parses activate', () => {
    expect(parseArgs(['activate', 'abc'])).toEqual({ command: 'activate', versionId: 'abc' });
  });

  it('tolerates the pnpm "--" separator', () => {
    expect(parseArgs(['--', 'import', 'dir'])).toEqual({ command: 'import', dir: 'dir', note: '' });
  });

  it.each([
    [[]],
    [['frobnicate']],
    [['import', 'a', 'b']],
    [['import', 'a', '--bogus']],
    [['import', 'a', '--note']],
    [['export', 'only-one']],
    [['export', 'a', 'b', 'c']],
    [['activate']],
    [['activate', 'a', 'b']],
    [['activate', 'a', '--note', 'x']],
  ])('rejects %j with a usage error', (argv) => {
    expect(() => parseArgs(argv)).toThrow(CliUsageError);
  });
});

describe('resolveImportDir (D34)', () => {
  it('uses the given directory as it is', () => {
    expect(resolveImportDir('some/dir', '/nowhere')).toBe('some/dir');
  });
  it('defaults to data/personal/corpus when it exists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'personal-'));
    expect(resolveImportDir(null, dir)).toBe(dir);
  });
  it('refuses a missing data/personal/corpus and says how to create it', () => {
    expect(() => resolveImportDir(null, join(tmpdir(), 'does-not-exist-xyz'))).toThrow(/cp -r data\/example data\/personal/);
  });
});

describe('assertReleaseReady (the full content check, personal data and its checks included)', () => {
  it('fails with the missing data/personal and the fix', () => {
    const root = mkdtempSync(join(tmpdir(), 'repo-'));
    expect(() => assertReleaseReady(layout(root))).toThrow(/content:check --release failed[\s\S]*cp -r data\/example data\/personal/);
  });
  it('passes for a complete data set, and needs the eval cases of data/personal/checks', () => {
    const root = mkdtempSync(join(tmpdir(), 'repo-'));
    cpSync(LAYOUT.content, join(root, 'content'), { recursive: true });
    cpSync(LAYOUT.example, join(root, 'data/personal'), { recursive: true }); // what `cp -r data/example data/personal` does
    expect(() => assertReleaseReady(layout(root))).not.toThrow();
    rmSync(join(root, 'data/personal/checks'), { recursive: true });
    expect(() => assertReleaseReady(layout(root))).toThrow(/data\/personal\/checks\/ has no \.yaml/);
  });

  describe('by eval mode, without data/personal/checks', () => {
    const withoutChecks = () => {
      const root = mkdtempSync(join(tmpdir(), 'repo-'));
      cpSync(LAYOUT.content, join(root, 'content'), { recursive: true });
      cpSync(LAYOUT.example, join(root, 'data/personal'), { recursive: true });
      rmSync(join(root, 'data/personal/checks'), { recursive: true });
      return layout(root);
    };

    it('all needs them, none does not', () => {
      const l = withoutChecks();
      expect(() => assertReleaseReady(l, { mode: 'all' })).toThrow(/data\/personal\/checks\/ has no \.yaml/);
      expect(() => assertReleaseReady(l, { mode: 'none' })).not.toThrow();
    });

    it('pick needs a case for each picked category, and a generic one counts', () => {
      const l = withoutChecks();
      expect(() => assertReleaseReady(l, { mode: 'pick', categories: ['attack', 'off_topic'] })).not.toThrow();
      expect(() => assertReleaseReady(l, { mode: 'pick', categories: ['attack', 'fact'] })).toThrow(/no eval case for the picked category: fact/);
    });
  });
});

describe('readConfig', () => {
  it('returns url and key when both are set', () => {
    expect(readConfig({ SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SERVICE_ROLE_KEY: 'k' })).toEqual({
      url: 'http://127.0.0.1:54321',
      serviceRoleKey: 'k',
    });
  });

  it('names the missing variables without echoing any value', () => {
    expect.assertions(3);
    try {
      readConfig({ SUPABASE_SERVICE_ROLE_KEY: 'super-secret-value' });
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain('SUPABASE_URL');
      expect(message).not.toContain('SUPABASE_SERVICE_ROLE_KEY=');
      expect(message).not.toContain('super-secret-value');
    }
  });
});

describe('parseArgs: release', () => {
  it('parses release with defaults and flags', () => {
    expect(parseArgs(['release', 'abc'])).toEqual({ command: 'release', draftId: 'abc', model: CHAT_CONFIG.model, maxCostUsd: undefined });
    expect(parseArgs(['release', 'abc', '--model', 'claude-haiku-5-5', '--max-cost', '2'])).toEqual({
      command: 'release',
      draftId: 'abc',
      model: 'claude-haiku-5-5',
      maxCostUsd: 2,
    });
  });

  it.each([
    [['release']],
    [['release', 'a', 'b']],
    [['release', 'a', '--model', 'two words']],
    [['release', 'a', '--max-cost', '-1']],
    [['release', 'a', '--note', 'x']],
    [['activate', 'a', '--model', 'claude-haiku-5-5']],
    [['import', 'a', '--max-cost', '1']],
  ])('rejects %j with a usage error', (argv) => {
    expect(() => parseArgs(argv)).toThrow(CliUsageError);
  });
});

describe('parseArgs: recheck and fingerprint-check (D19 eval fingerprint)', () => {
  it('parses recheck with and without --max-cost', () => {
    expect(parseArgs(['recheck'])).toEqual({ command: 'recheck', maxCostUsd: undefined });
    expect(parseArgs(['recheck', '--max-cost', '5'])).toEqual({ command: 'recheck', maxCostUsd: 5 });
  });

  it('parses fingerprint-check', () => {
    expect(parseArgs(['fingerprint-check'])).toEqual({ command: 'fingerprint-check' });
  });

  it.each([
    [['recheck', 'abc']],
    [['recheck', '--max-cost', '-1']],
    [['recheck', '--max-cost', 'free']],
    [['recheck', '--model', 'claude-haiku-5-5']],
    [['recheck', '--note', 'x']],
    [['fingerprint-check', 'abc']],
    [['fingerprint-check', '--max-cost', '1']],
  ])('rejects %j with a usage error', (argv) => {
    expect(() => parseArgs(argv)).toThrow(CliUsageError);
  });
});

describe('parseArgs: maintenance', () => {
  it('parses maintenance and rejects arguments and flags', () => {
    expect(parseArgs(['maintenance'])).toEqual({ command: 'maintenance' });
    expect(() => parseArgs(['maintenance', 'x'])).toThrow(CliUsageError);
    expect(() => parseArgs(['maintenance', '--max-cost', '1'])).toThrow(CliUsageError);
  });
});
