// Unit tests for the pure parts of `pnpm db:seed-local` and for the environment the corpus subprocess receives
// (no Supabase needed; runs in plain `pnpm test`).
import { afterEach, describe, expect, it, vi } from 'vitest';

const runCommand = vi.hoisted(() => vi.fn());
vi.mock('./proc.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('./proc.ts')>()), runCommand }));

import { alreadySeededId, fixtureNote, isStackRunning, parseStackEnv } from './seed-local.ts';
import { NonLocalDatabaseError, assertLocalSupabaseUrl, seedFixtureCorpus } from './seed.ts';

describe('parseStackEnv', () => {
  it('reads API_URL and SERVICE_ROLE_KEY, ignoring surrounding text', () => {
    const out = `warning\n${JSON.stringify({ API_URL: 'http://127.0.0.1:1', SERVICE_ROLE_KEY: 'k', ANON_KEY: 'a' })}\n`;
    expect(parseStackEnv(out)).toEqual({ apiUrl: 'http://127.0.0.1:1', serviceKey: 'k' });
  });

  it('says to run pnpm db:start when there is no JSON', () => {
    expect(() => parseStackEnv('failed to inspect container')).toThrow('pnpm db:start');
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

describe('local guard', () => {
  it('accepts loopback http only', () => {
    for (const url of ['http://127.0.0.1:54321', 'http://localhost:54321', 'http://[::1]:54321']) expect(() => assertLocalSupabaseUrl(url)).not.toThrow();
    for (const url of ['https://abc.supabase.co', 'http://example.com', 'https://127.0.0.1', 'http://user:pw@127.0.0.1', 'nonsense']) {
      expect(() => assertLocalSupabaseUrl(url)).toThrow(NonLocalDatabaseError);
    }
  });
});

describe('idempotency marker', () => {
  const files = [{ name: 'b.md', content: 'two' }, { name: 'a.md', content: 'one' }];

  it('is stable, order independent and changes with the content', () => {
    const note = fixtureNote(files);
    expect(fixtureNote([...files].reverse())).toBe(note);
    expect(fixtureNote([{ name: 'a.md', content: 'one' }, { name: 'b.md', content: 'TWO' }])).not.toBe(note);
    expect(fixtureNote([{ name: 'a.md', content: 'one' }])).not.toBe(note);
  });

  it('recognises only an active version carrying the same note', () => {
    const note = fixtureNote(files);
    expect(alreadySeededId([{ id: 'v1', note }], note)).toBe('v1');
    expect(alreadySeededId([{ id: 'v2', note: 'something else' }], note)).toBeNull();
    expect(alreadySeededId([], note)).toBeNull();
  });
});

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
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([{ content_hash: 'h' }]), { status: 200 })));

    const { versionId } = await seedFixtureCorpus({ apiUrl: 'http://127.0.0.1:9', serviceKey: 'local-key', repoRoot: '/repo', note: 'n' });

    expect(versionId).toBe('11111111-1111-1111-1111-111111111111');
    const [command, args, options] = runCommand.mock.calls[0] as [string, string[], { env: NodeJS.ProcessEnv }];
    expect(command).toBe(process.execPath); // plain node, not `pnpm corpus` (which loads .env.local)
    expect(args.join(' ')).not.toContain('--env-file');
    expect(args).toContain('n');
    expect(options.env['SUPABASE_URL']).toBe('http://127.0.0.1:9');
    expect(options.env['SUPABASE_SERVICE_ROLE_KEY']).toBe('local-key');
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_EVAL_API_KEY', 'DATABASE_URL']) expect(options.env[name]).toBeUndefined();
    expect(Object.values(options.env)).not.toContain('prod-key');
    expect(Object.values(options.env)).not.toContain('https://prod.example');
  });

  it('refuses a non-loopback URL before spawning anything', async () => {
    await expect(seedFixtureCorpus({ apiUrl: 'https://abc.supabase.co', serviceKey: 'k', repoRoot: '/repo' })).rejects.toThrow(NonLocalDatabaseError);
    expect(runCommand).not.toHaveBeenCalled();
  });
});
