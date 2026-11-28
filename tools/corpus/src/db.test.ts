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

describe('the questions to review', () => {
  const stub = (reply: unknown) => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal('fetch', async (input: unknown, init: RequestInit = {}) => {
      calls.push({ url: String(input), body: JSON.parse((init.body as string) ?? 'null') });
      return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    return { calls, db: createSupabaseCorpusDb('http://127.0.0.1:9', 'k') };
  };

  it('are listed through the function the service key may call', async () => {
    const row = { id: 7, question: 'q', source: 'judgement', times: 2, previous_question: null, reply: 'r', created_at: 'c', last_asked_at: 'l' };
    const { calls, db } = stub([row]);
    expect(await db.listOpenQuestions(40)).toEqual([{ id: 7, question: 'q', source: 'judgement', times: 2, previousQuestion: null, reply: 'r', askedAt: 'c', lastAskedAt: 'l' }]);
    expect(calls).toEqual([{ url: 'http://127.0.0.1:9/rest/v1/rpc/list_open_questions', body: { p_limit: 40 } }]);
  });

  it('are counted, and marked by id', async () => {
    const counted = stub(5);
    expect(await counted.db.countOpenQuestions()).toBe(5);
    const marked = stub(2);
    expect(await marked.db.setQuestionStatus([1, 2], 'answered')).toBe(2);
    expect(marked.calls[0]).toEqual({ url: 'http://127.0.0.1:9/rest/v1/rpc/set_question_status', body: { p_ids: [1, 2], p_status: 'answered' } });
  });
});
