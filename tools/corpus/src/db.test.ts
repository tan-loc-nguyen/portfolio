// The real adapter against a stubbed PostgREST: a column left out of a select would silence a warning.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSupabaseCorpusDb } from './db';

afterEach(() => vi.unstubAllGlobals());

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
