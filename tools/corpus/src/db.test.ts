// The real adapter against a stubbed PostgREST: a column left out of a select would silence a warning.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSupabaseCorpusDb } from './db';

afterEach(() => vi.unstubAllGlobals());

describe('listVersions', () => {
  it('lists the newest versions, which a roll back picks from, without their documents or reports', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (input: unknown) => {
      urls.push(String(input));
      const row = { id: 'v1', status: 'archived', note: 'n', created_at: '2026-11-26T00:00:00Z', eval_mode: 'skipped' };
      return new Response(JSON.stringify([row]), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    expect(await createSupabaseCorpusDb('http://127.0.0.1:9', 'k').listVersions()).toEqual([
      { id: 'v1', status: 'archived', note: 'n', createdAt: '2026-11-26T00:00:00Z', evalMode: 'skipped' },
    ]);
    const query = new URL(urls[0] as string).searchParams;
    expect(query.get('select')?.split(',')).toEqual(['id', 'status', 'note', 'created_at', 'eval_mode']);
    expect(query.get('order')).toBe('created_at.desc');
    expect(query.get('limit')).toBe('20');
  });
});

describe('a refused request', () => {
  it("keeps PostgREST's code on the error, beside its text", async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ code: 'PGRST205', message: "Could not find the table 'public.corpus_versions' in the schema cache" }), { status: 404, headers: { 'content-type': 'application/json' } }));
    const error = await createSupabaseCorpusDb('http://127.0.0.1:9', 'k').activeVersionId().catch((e: unknown) => e as Error & { code?: string });
    expect(error).toMatchObject({ code: 'PGRST205', message: "read active version: Could not find the table 'public.corpus_versions' in the schema cache" });
  });
});

describe('getVersion', () => {
  it('reads what the warnings need about the version', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (input: unknown) => {
      urls.push(String(input));
      return new Response(JSON.stringify([{ status: 'ready' }]), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    await createSupabaseCorpusDb('http://127.0.0.1:9', 'k').getVersion('v');
    expect(new URL(urls[0] as string).searchParams.get('select')?.split(',')).toEqual(
      expect.arrayContaining(['status', 'content_hash', 'eval_mode', 'eval_cases', 'eval_full_fingerprint']),
    );
  });
});
