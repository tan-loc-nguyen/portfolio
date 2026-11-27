// Unit tests for the pure parts of `pnpm db:seed-local` and for what the seed sends to the database
// (no Supabase needed; runs in plain `pnpm test`).
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const runCommand = vi.hoisted(() => vi.fn());
vi.mock('./proc.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('./proc.ts')>()), runCommand }));

import { alreadySeededId, parseSeedArgs, parseStackEnv, readCorpusFiles, readLocalStack, seedLocal, seedNote } from './seed-local.ts';
import { NonLocalDatabaseError, assertLocalSupabaseUrl, seedFixtureCorpus } from './seed.ts';
import { stackConfig } from '../../../../tools/platform/src/localStack.ts';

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

describe('readLocalStack', () => {
  const statusJson = JSON.stringify({ linked_project: null, API_URL: 'http://127.0.0.1:1', SERVICE_ROLE_KEY: 'k', message: '' });
  afterEach(() => runCommand.mockReset());

  it('asks the Docker CLI once, for JSON', async () => {
    runCommand.mockResolvedValueOnce({ code: 0, stdout: statusJson, stderr: '' });
    await expect(readLocalStack()).resolves.toEqual({ apiUrl: 'http://127.0.0.1:1', serviceKey: 'k' });
    expect(runCommand).toHaveBeenCalledTimes(1);
    const [, args] = runCommand.mock.calls[0] as [string, string[]];
    expect(args).toEqual(expect.arrayContaining(['status', '--output-format', 'json']));
    expect(args).not.toContain('--env');
  });

  // the forker's chat preview seeds through this: Windows cannot spawn node_modules/.bin/supabase.cmd without a shell
  it('runs the CLI\'s JS entry with node, never the .bin shim', async () => {
    runCommand.mockResolvedValueOnce({ code: 0, stdout: statusJson, stderr: '' });
    await readLocalStack();
    const [command, args] = runCommand.mock.calls[0] as [string, string[]];
    expect(command).toBe(process.execPath);
    expect(args[0]).toMatch(/node_modules[/\\]supabase[/\\]dist[/\\]supabase\.js$/);
  });

  it('reports a pretty table as non-JSON, not as a stopped stack', async () => {
    runCommand.mockResolvedValueOnce({ code: 0, stdout: '| Service | URL |\n| API | http://127.0.0.1:1 |', stderr: '' });
    await expect(readLocalStack()).rejects.toThrow('did not return JSON');
  });

  it('reports KEY=value output as non-JSON', async () => {
    runCommand.mockResolvedValueOnce({ code: 0, stdout: 'API_URL="http://127.0.0.1:1"', stderr: '' });
    await expect(readLocalStack()).rejects.toThrow('did not return JSON');
  });

  it('says to run pnpm db:start when the stack is stopped (the command fails)', async () => {
    runCommand.mockResolvedValueOnce({ code: 1, stdout: '{"_tag":"Error"}', stderr: '' });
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
const rpcCalls = (requests: Request[]) =>
  requests.filter((r) => r.url.includes('/rpc/')).map((r) => ({ rpc: r.url.split('/rpc/')[1], body: JSON.parse(r.body) as unknown }));

type Request = { url: string; method: string; headers: Record<string, string>; body: string; signal: AbortSignal | null | undefined };

const VERSION = '11111111-1111-1111-1111-111111111111';

/** PostgREST as the corpus import and the two gates see it; `fail` answers the document insert with that error. */
function fakePostgrest(fail?: string) {
  const requests: Request[] = [];
  vi.stubGlobal('fetch', async (input: unknown, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    requests.push({ url, method, headers: Object.fromEntries(new Headers(init.headers)), body: typeof init.body === 'string' ? init.body : '', signal: init.signal });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    if (url.includes('/rpc/')) return new Response(null, { status: 204 });
    if (url.includes('/corpus_documents')) return fail === undefined ? new Response(null, { status: 201 }) : json({ message: fail }, 400);
    if (method === 'POST') return json({ id: VERSION }, 201);
    if (method === 'DELETE') return new Response(null, { status: 204 });
    return json([{ status: 'draft', content_hash: 'h' }]);
  });
  return requests;
}

/** A repo root whose `dir` holds the example corpus. */
function repoWith(dir: string): string {
  const root = mkdtempSync(join(tmpdir(), 'seed-repo-'));
  cpSync(fileURLToPath(new URL('../../../../data/example/corpus', import.meta.url)), join(root, dir), { recursive: true });
  return root;
}

describe('seedFixtureCorpus (imports in process, with the URL and key it was given)', () => {
  const saved = { ...process.env };
  const roots: string[] = [];
  const seed = (dir: string, over: Partial<Parameters<typeof seedFixtureCorpus>[0]> = {}) => {
    const repoRoot = repoWith(dir);
    roots.push(repoRoot);
    return seedFixtureCorpus({ apiUrl: 'http://127.0.0.1:9', serviceKey: 'local-key', repoRoot, corpusDir: dir, ...over });
  };
  afterEach(() => {
    process.env = { ...saved };
    vi.unstubAllGlobals();
    runCommand.mockReset();
    roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
  });

  it('talks only to the given local stack with the given key, never with owner values, and spawns nothing', async () => {
    Object.assign(process.env, {
      SUPABASE_URL: 'https://prod.example',
      SUPABASE_SERVICE_ROLE_KEY: 'prod-key',
      ANTHROPIC_API_KEY: 'sk-ant-real',
      DATABASE_URL: 'postgres://prod',
    });
    const requests = fakePostgrest();

    await expect(seed('data/personal/corpus', { note: 'n' })).resolves.toEqual({ versionId: VERSION });

    expect(runCommand).not.toHaveBeenCalled(); // no CLI, so nothing resolves a target or loads .env.local
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.url.startsWith('http://127.0.0.1:9/rest/v1/')).toBe(true);
      expect(request.headers['apikey']).toBe('local-key');
      expect(request.headers['authorization']).toBe('Bearer local-key');
    }
    expect(JSON.stringify(requests)).not.toMatch(/prod-key|prod\.example|sk-ant-real/);
    expect(JSON.parse(requests[0]!.body)).toMatchObject({ note: 'n' });
    expect(rpcCalls(requests)).toEqual([
      { rpc: 'record_eval_skip', body: { p_version: VERSION, p_hash: 'h' } },
      { rpc: 'activate_corpus_version', body: { p_version: VERSION } },
    ]);
  });

  it('gives every request a timeout, so a stalled local API fails the seed instead of hanging it', async () => {
    const requests = fakePostgrest();
    await seed('data/example/corpus');
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) expect(request.signal).toBeInstanceOf(AbortSignal);
  });

  it('a failed import reports the head of the error with the key scrubbed, even when the key straddles the cut', async () => {
    fakePostgrest(`HEADER ${'e'.repeat(1900)}${'local-key'.repeat(30)}${'f'.repeat(3000)}`);
    const error = (await seed('data/example/corpus').catch((e: unknown) => e)) as Error;
    expect(error.message).toContain('HEADER');
    expect(error.message).not.toContain('local-');
    expect(error.message.length).toBeLessThan(2100);
    expect(error.cause).toBeUndefined(); // the original error carries the key
  });

  it('refuses a non-loopback URL before any request', async () => {
    const requests = fakePostgrest();
    await expect(seed('data/example/corpus', { apiUrl: 'https://abc.supabase.co' })).rejects.toThrow(NonLocalDatabaseError);
    expect(requests).toEqual([]);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('records a skip, never a report, and keeps the TEST ONLY note default for the chat integration suite', async () => {
    const requests = fakePostgrest();

    await seed('data/example/corpus');

    expect(JSON.parse(requests[0]!.body)).toMatchObject({ note: 'TEST ONLY: fixture corpus for the chat integration suite' });
    expect(rpcCalls(requests).map((c) => c.rpc)).toEqual(['record_eval_skip', 'activate_corpus_version']);
    expect(JSON.stringify(rpcCalls(requests))).not.toMatch(/p_report|record_eval_pass/);
  });
});

// containers publishing the port say nothing about who answers on it, and the seed imports and activates your corpus there
describe('seedLocal: nothing before the database is proven to be this project\'s own', () => {
  const STACK = { apiUrl: 'http://127.0.0.1:55321', serviceKey: 'sb_secret_SENTINELlocal' };
  const REPO = fileURLToPath(new URL('../../../../', import.meta.url));

  function deps({ proofs = [true] as boolean[], read = () => Response.json([]) } = {}) {
    const events: string[] = [];
    let asked = 0;
    return {
      events,
      deps: {
        root: REPO,
        stack: async () => STACK,
        prove: async (stack: typeof STACK) => {
          events.push(`prove ${stack.apiUrl}`);
          // the last answer holds for every later one
          if (!proofs[Math.min(asked++, proofs.length - 1)]) throw new Error('not shown to be this project\'s own database');
        },
        fetch: (async (url: string) => {
          events.push(`read ${new URL(url).origin}`);
          return read();
        }) as typeof fetch,
        seed: async (options: { apiUrl: string; corpusDir: string }) => {
          events.push(`seed ${options.apiUrl} ${options.corpusDir}`);
          return { versionId: 'v1' };
        },
        log: (line: string) => void events.push(`log ${line}`),
      },
    };
  }
  const run = (made: ReturnType<typeof deps>) => seedLocal([], made.deps).then(() => undefined, (e: unknown) => e as Error);
  const through = (made: ReturnType<typeof deps>) => made.events.filter((e) => !e.startsWith('log '));

  it('reads and writes nothing when the proof fails', async () => {
    const made = deps({ proofs: [false] });
    const error = await run(made);
    expect(error?.message).toMatch(/not shown to be/);
    expect(through(made)).toEqual([`prove ${STACK.apiUrl}`]);
    expect(error?.message).not.toMatch(/db:reset/);
  });

  it('proves the very address it then reads and writes', async () => {
    const made = deps();
    expect(await run(made)).toBeUndefined();
    expect(through(made)).toEqual([`prove ${STACK.apiUrl}`, `read ${STACK.apiUrl}`, `seed ${STACK.apiUrl} data/example/corpus`]);
  });

  it('names a reset for an unreadable table only after proving the database again', async () => {
    const made = deps({ read: () => new Response('{}', { status: 404 }) });
    const error = await run(made);
    expect(error?.message).toMatch(/HTTP 404.*db:reset.*erases/s);
    // the reset goes through the database port, which the proof of the API does not speak for
    expect(error?.message).toContain(`first check who listens on port ${stackConfig(REPO).db}`);
    expect(through(made)).toEqual([`prove ${STACK.apiUrl}`, `read ${STACK.apiUrl}`, `prove ${STACK.apiUrl}`]);
  });

  it('names no reset when the second proof fails', async () => {
    const made = deps({ proofs: [true, false], read: () => new Response('{}', { status: 404 }) });
    const error = await run(made);
    expect(error?.message).toMatch(/not shown to be/);
    expect(error?.message).not.toMatch(/db:reset/);
  });
});
