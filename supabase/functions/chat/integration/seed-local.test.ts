// Unit tests for the pure parts of `pnpm db:seed-local` and for the environment the corpus subprocess receives
// (no Supabase needed; runs in plain `pnpm test`).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const runCommand = vi.hoisted(() => vi.fn());
vi.mock('./proc.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('./proc.ts')>()), runCommand }));

import { alreadySeededId, isStackRunning, parseSeedArgs, parseStackEnv, readCorpusFiles, readLocalStack, seedNote } from './seed-local.ts';
import { NonLocalDatabaseError, assertLocalSupabaseUrl, seedFixtureCorpus } from './seed.ts';

describe('parseStackEnv', () => {
  it('reads API_URL and SERVICE_ROLE_KEY, ignoring surrounding text', () => {
    const out = `warning\n${JSON.stringify({ API_URL: 'http://127.0.0.1:1', SERVICE_ROLE_KEY: 'k', ANON_KEY: 'a' })}\n`;
    expect(parseStackEnv(out)).toEqual({ apiUrl: 'http://127.0.0.1:1', serviceKey: 'k' });
  });

  it('says the CLI did not return JSON for KEY=value output, without echoing values', () => {
    const run = () => parseStackEnv('API_URL="http://127.0.0.1:1"\nSERVICE_ROLE_KEY="secret-value"\n');
    expect(run).toThrow('did not return JSON');
    expect(run).not.toThrow(/secret-value/);
  });

  it('names the missing variables without echoing values', () => {
    const run = () => parseStackEnv(JSON.stringify({ API_URL: 'http://127.0.0.1:1', ANON_KEY: 'secret-value' }));
    expect(run).toThrow('API_URL and SERVICE_ROLE_KEY');
    expect(run).not.toThrow(/secret-value/);
  });
});

describe('isStackRunning', () => {
  it('needs a reachable owner and a running lifecycle', () => {
    expect(isStackRunning('{"owner":"reachable","lifecycle":"running"}')).toBe(true);
    expect(isStackRunning('{"owner":"reachable","lifecycle":"stopped"}')).toBe(false);
    expect(isStackRunning('{"owner":"unreachable","lifecycle":"running"}')).toBe(false);
    expect(isStackRunning('not json')).toBe(false);
  });
});

describe('readLocalStack', () => {
  const statusJson = JSON.stringify({ owner: 'reachable', lifecycle: 'running' });
  const envJson = JSON.stringify({ API_URL: 'http://127.0.0.1:1', SERVICE_ROLE_KEY: 'k' });
  afterEach(() => runCommand.mockReset());

  it('asks for JSON explicitly on both status calls', async () => {
    runCommand.mockResolvedValueOnce({ code: 0, stdout: statusJson, stderr: '' }).mockResolvedValueOnce({ code: 0, stdout: envJson, stderr: '' });
    await expect(readLocalStack()).resolves.toEqual({ apiUrl: 'http://127.0.0.1:1', serviceKey: 'k' });
    const calls = runCommand.mock.calls as Array<[string, string[]]>;
    expect(calls[0]![1]).toEqual(expect.arrayContaining(['status', '--output-format', 'json']));
    expect(calls[1]![1]).toEqual(expect.arrayContaining(['status', '--env', '--output-format', 'json']));
  });

  it('reports a pretty table as non-JSON, not as a stopped stack', async () => {
    runCommand.mockResolvedValueOnce({ code: 0, stdout: '| Service | URL |\n| API | http://127.0.0.1:1 |', stderr: '' });
    await expect(readLocalStack()).rejects.toThrow('did not return JSON');
  });

  it('reports KEY=value output from `status --env` as non-JSON', async () => {
    runCommand.mockResolvedValueOnce({ code: 0, stdout: statusJson, stderr: '' }).mockResolvedValueOnce({ code: 0, stdout: 'API_URL="http://127.0.0.1:1"', stderr: '' });
    await expect(readLocalStack()).rejects.toThrow('did not return JSON');
  });

  it('says to run pnpm db:start when the stack is stopped or the command fails', async () => {
    runCommand.mockResolvedValueOnce({ code: 0, stdout: '{"owner":"reachable","lifecycle":"stopped"}', stderr: '' });
    await expect(readLocalStack()).rejects.toThrow('pnpm db:start');
    runCommand.mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'failed' });
    await expect(readLocalStack()).rejects.toThrow('pnpm db:start');
  });
});

describe('local guard', () => {
  it('accepts loopback http only', () => {
    for (const url of ['http://127.0.0.1:54321', 'http://localhost:54321', 'http://[::1]:54321']) expect(() => assertLocalSupabaseUrl(url)).not.toThrow();
    for (const url of ['https://abc.supabase.co', 'http://example.com', 'https://127.0.0.1', 'http://user:pw@127.0.0.1', 'nonsense']) {
      expect(() => assertLocalSupabaseUrl(url)).toThrow(NonLocalDatabaseError);
    }
  });
});

describe('parseSeedArgs', () => {
  it('seeds the fixture with no flag and the owner corpus with --personal', () => {
    expect(parseSeedArgs([])).toBe('fixture');
    expect(parseSeedArgs(['--personal'])).toBe('personal');
  });

  it('rejects anything else with usage', () => {
    for (const argv of [['--persona'], ['personal'], ['--personal', '--personal'], ['--personal', 'x']]) {
      expect(() => parseSeedArgs(argv)).toThrow('usage: pnpm db:seed-local [--personal]');
    }
  });
});

describe('readCorpusFiles', () => {
  const roots: string[] = [];
  const rootWith = (dir?: string): string => {
    const root = mkdtempSync(join(tmpdir(), 'seed-local-'));
    roots.push(root);
    if (dir !== undefined) {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, 'a.md'), 'one');
      writeFileSync(join(root, dir, 'ignored.txt'), 'x');
    }
    return root;
  };
  afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

  it('reads the .md files of the directory that belongs to the source', () => {
    expect(readCorpusFiles(rootWith('data/example/corpus'), 'fixture')).toEqual([{ name: 'a.md', content: 'one' }]);
    expect(readCorpusFiles(rootWith('data/personal/corpus'), 'personal')).toEqual([{ name: 'a.md', content: 'one' }]);
    expect(() => readCorpusFiles(rootWith('data/example/corpus'), 'personal')).toThrow('data/personal/corpus does not exist');
  });

  it('names the fix when data/personal/corpus is missing', () => {
    expect(() => readCorpusFiles(rootWith(), 'personal')).toThrow('cp -r data/example data/personal');
  });
});

describe('idempotency marker', () => {
  const files = [{ name: 'b.md', content: 'two' }, { name: 'a.md', content: 'one' }];

  it('is stable, order independent and changes with the content', () => {
    const note = seedNote('fixture', files);
    expect(seedNote('fixture', [...files].reverse())).toBe(note);
    expect(seedNote('fixture', [{ name: 'a.md', content: 'one' }, { name: 'b.md', content: 'TWO' }])).not.toBe(note);
    expect(seedNote('fixture', [{ name: 'a.md', content: 'one' }])).not.toBe(note);
  });

  it('is distinct per source and keeps the fixture string unchanged', () => {
    expect(seedNote('fixture', files)).toMatch(/^LOCAL SEED: fixture corpus \(Alex Example\) sha256:[0-9a-f]{16}$/);
    expect(seedNote('personal', files)).toMatch(/^LOCAL SEED: personal corpus sha256:[0-9a-f]{16}$/);
    expect(seedNote('personal', files).slice(-16)).toBe(seedNote('fixture', files).slice(-16));
  });

  it('recognises only an active version carrying the same note', () => {
    const note = seedNote('fixture', files);
    expect(alreadySeededId([{ id: 'v1', note: seedNote('personal', files) }], note)).toBeNull();
    expect(alreadySeededId([{ id: 'v1', note }], note)).toBe('v1');
    expect(alreadySeededId([{ id: 'v2', note: 'something else' }], note)).toBeNull();
    expect(alreadySeededId([], note)).toBeNull();
  });
});

/** The RPCs the seed called, in order, with their bodies. */
const rpcCalls = (fetchMock: { mock: { calls: unknown[][] } }) =>
  fetchMock.mock.calls
    .filter((c) => String(c[0]).includes('/rpc/'))
    .map((c) => ({ rpc: String(c[0]).split('/rpc/')[1], body: JSON.parse((c[1] as { body: string }).body) as unknown }));

describe('environment handed to the corpus subprocess', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    vi.unstubAllGlobals();
    runCommand.mockReset();
  });

  it('carries only the local URL and key, never owner values, and does not load .env.local', async () => {
    Object.assign(process.env, {
      SUPABASE_URL: 'https://prod.example',
      SUPABASE_SERVICE_ROLE_KEY: 'prod-key',
      ANTHROPIC_API_KEY: 'sk-ant-real',
      ANTHROPIC_EVAL_API_KEY: 'sk-ant-eval',
      DATABASE_URL: 'postgres://prod',
      VERCEL_DEPLOY_HOOK_URL: 'https://hook.example',
    });
    runCommand.mockResolvedValue({ code: 0, stdout: 'imported as draft version 11111111-1111-1111-1111-111111111111', stderr: '' });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify([{ content_hash: 'h' }]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const { versionId } = await seedFixtureCorpus({ apiUrl: 'http://127.0.0.1:9', serviceKey: 'local-key', repoRoot: '/repo', corpusDir: 'data/personal/corpus', note: 'n' });

    expect(versionId).toBe('11111111-1111-1111-1111-111111111111');
    const [command, args, options] = runCommand.mock.calls[0] as [string, string[], { env: NodeJS.ProcessEnv }];
    expect(command).toBe(process.execPath); // plain node, not `pnpm corpus` (which loads .env.local)
    expect(args.join(' ')).not.toContain('--env-file');
    expect(args.slice(args.indexOf('import'), args.indexOf('--note'))).toEqual(['import', 'data/personal/corpus']);
    expect(args).toContain('n');
    expect(rpcCalls(fetchMock)).toEqual([
      { rpc: 'record_eval_skip', body: { p_version: versionId, p_hash: 'h' } },
      { rpc: 'activate_corpus_version', body: { p_version: versionId } },
    ]);
    expect(options.env['SUPABASE_URL']).toBe('http://127.0.0.1:9');
    expect(options.env['SUPABASE_SERVICE_ROLE_KEY']).toBe('local-key');
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_EVAL_API_KEY', 'DATABASE_URL']) expect(options.env[name]).toBeUndefined();
    expect(Object.values(options.env)).not.toContain('prod-key');
    expect(Object.values(options.env)).not.toContain('https://prod.example');
  });

  it('a failed import reports the head of stderr with the key scrubbed, even when the key straddles the cut', async () => {
    runCommand.mockResolvedValue({ code: 1, stdout: '', stderr: `HEADER ${'e'.repeat(1985)}local-key${'f'.repeat(3000)}` });
    const failure = seedFixtureCorpus({ apiUrl: 'http://127.0.0.1:9', serviceKey: 'local-key', repoRoot: '/repo', corpusDir: 'data/example/corpus' });
    await expect(failure).rejects.toThrow('HEADER');
    await expect(failure).rejects.not.toThrow('local-');
  });

  it('refuses a non-loopback URL before spawning anything', async () => {
    await expect(seedFixtureCorpus({ apiUrl: 'https://abc.supabase.co', serviceKey: 'k', repoRoot: '/repo', corpusDir: 'data/example/corpus' })).rejects.toThrow(NonLocalDatabaseError);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('records a skip, never a report, and keeps the TEST ONLY note default for the chat integration suite', async () => {
    runCommand.mockResolvedValue({ code: 0, stdout: 'imported as draft version 11111111-1111-1111-1111-111111111111', stderr: '' });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify([{ content_hash: 'h' }]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await seedFixtureCorpus({ apiUrl: 'http://127.0.0.1:9', serviceKey: 'local-key', repoRoot: '/repo', corpusDir: 'data/example/corpus' });

    const args = (runCommand.mock.calls[0] as [string, string[]])[1];
    expect(args.slice(args.indexOf('import'))).toEqual(['import', 'data/example/corpus', '--note', 'TEST ONLY: fixture corpus for the chat integration suite']);
    expect(rpcCalls(fetchMock).map((c) => c.rpc)).toEqual(['record_eval_skip', 'activate_corpus_version']);
    expect(JSON.stringify(rpcCalls(fetchMock))).not.toMatch(/p_report|record_eval_pass/);
  });
});
