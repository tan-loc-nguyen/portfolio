import { describe, expect, it } from 'vitest';
import { CliUsageError, parseArgs, readConfig } from './cli';

describe('parseArgs', () => {
  it('parses import with and without --note', () => {
    expect(parseArgs(['import', 'dir'])).toEqual({ command: 'import', dir: 'dir', note: '' });
    expect(parseArgs(['import', 'dir', '--note', 'fixtures'])).toEqual({ command: 'import', dir: 'dir', note: 'fixtures' });
    expect(parseArgs(['import', '--note=hello world', 'dir'])).toEqual({ command: 'import', dir: 'dir', note: 'hello world' });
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
    [['import']],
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
