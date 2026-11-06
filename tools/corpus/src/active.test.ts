import { describe, expect, it } from 'vitest';
import { ActiveReadError, activeRowsToDocs, assertPublishableKey, readActiveRows } from './active';

type FetchInput = Parameters<typeof globalThis.fetch>[0];
const URL_ = 'https://proj-ref.supabase.co';
const KEY = 'sb_publishable_TESTKEY0123456789';
const jwt = (role: string) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.sig`;

const row = { version_id: 'v1', content_hash: 'h', slug: 'profile', type: 'profile', title: 'P', url: null, frontmatter: { a: 1 }, body: 'b' };
const failure = async (work: Promise<unknown>): Promise<ActiveReadError> => {
  try {
    await work;
  } catch (error) {
    return error as ActiveReadError;
  }
  throw new Error('expected a rejection');
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('assertPublishableKey', () => {
  it.each([['sb_secret_abcdefghij'], [jwt('service_role')]])('refuses a secret key (%s)', (key) => {
    expect(() => assertPublishableKey(key)).toThrow(/secret \(service\) key/);
  });

  it.each([[KEY], [jwt('anon')], ['not-a-jwt'], ['eyJ.%%%.x']])('accepts %s', (key) => {
    expect(() => assertPublishableKey(key)).not.toThrow();
  });
});

describe('readActiveRows', () => {
  it('asks PostgREST for the active_corpus columns ordered by slug, with the key, and returns the rows', async () => {
    const seen: { url: string; apikey: string | null }[] = [];
    const fetch = (input: FetchInput, init?: RequestInit) => {
      seen.push({ url: String(input), apikey: new Headers(init?.headers).get('apikey') });
      return Promise.resolve(json([row]));
    };
    expect(await readActiveRows(URL_, KEY, { fetch })).toEqual([row]);
    const call = new URL(seen[0]?.url ?? '');
    expect(call.pathname).toBe('/rest/v1/active_corpus');
    expect(call.searchParams.get('select')).toBe('version_id,content_hash,slug,type,title,url,frontmatter,body');
    expect(call.searchParams.get('order')).toBe('slug.asc');
    expect(seen[0]?.apikey).toBe(KEY);
  });

  it('refuses a service key before any request', async () => {
    let calls = 0;
    const fetch = () => {
      calls += 1;
      return Promise.resolve(json([]));
    };
    await expect(readActiveRows(URL_, 'sb_secret_abcdefghij', { fetch })).rejects.toBeInstanceOf(ActiveReadError);
    expect(calls).toBe(0);
  });

  it('reports a PostgREST error by code, never the message, URL or key', async () => {
    const fetch = () => Promise.resolve(json({ code: 'PGRST301', message: `bad ${KEY} at ${URL_}` }, 401));
    const error = await failure(readActiveRows(URL_, KEY, { fetch }));
    expect(error).toBeInstanceOf(ActiveReadError);
    expect(error.code).toBe('PGRST301');
    expect(`${error.message} ${error.code}`).not.toMatch(/proj-ref|TESTKEY/);
  });

  it('names the HTTP status when the error has no code, and a failed fetch by FETCH_FAILED', async () => {
    const noCode = await failure(readActiveRows(URL_, KEY, { fetch: () => Promise.resolve(json({ message: 'Invalid API key' }, 401)) }));
    expect(noCode.code).toBe('HTTP_401');
    const down = await failure(readActiveRows(URL_, KEY, { fetch: () => Promise.reject(new TypeError(`fetch failed ${URL_}`)) }));
    expect(down.code).toBe('FETCH_FAILED');
    expect(`${down.message} ${down.code}`).not.toContain('proj-ref');
  });

  it('stops a request when the signal aborts', async () => {
    const controller = new AbortController();
    const fetch = (_: FetchInput, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    const pending = failure(readActiveRows(URL_, KEY, { fetch, signal: controller.signal }));
    setTimeout(() => controller.abort(), 10);
    expect((await pending).code).toBe('FETCH_FAILED');
  });
});

describe('activeRowsToDocs', () => {
  it('keeps slug, type, title, url, frontmatter and body', () => {
    expect(activeRowsToDocs([row])).toEqual([{ slug: 'profile', type: 'profile', title: 'P', url: null, frontmatter: { a: 1 }, body: 'b' }]);
  });
});
