import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { LIMITS } from '@portfolio/shared/chat';
import type { ChatEvent } from '@portfolio/shared/chat';
import { createHandler, runAdmittedTurn, withDocsCache } from './handler.ts';
import type { AdmittedTurn, Deps } from './handler.ts';
import { hashIp } from './request.ts';
import { ADMITTED, GATEWAY_IP, ORIGIN, PREVIEW, SESSION, TEST_ENV, VERSION, chatRequest, makeFakeDb, readEvents } from './testkit.ts';

const NOW = new Date('2026-11-17T23:59:30.000Z');

function setup(opts: { db?: ReturnType<typeof makeFakeDb>; runner?: (ctx: AdmittedTurn) => Promise<void> } = {}) {
  const db = opts.db ?? makeFakeDb();
  const modelCalls: unknown[] = [];
  const anthropic = { beta: { messages: { stream: (...a: unknown[]) => { modelCalls.push(a); throw new Error('no model call expected'); } } } } as unknown as Deps['anthropic'];
  const deps: Deps = { db, anthropic, now: () => NOW, env: TEST_ENV };
  const handler = createHandler(deps, opts.runner ?? runAdmittedTurn);
  return { db, handler, modelCalls, deps };
}

const done = (events: ChatEvent[]) => events.at(-1);

let logSpy: MockInstance<typeof console.log>;
beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const logged = () => logSpy.mock.calls.map((c) => String(c[0]));

describe('CORS and method', () => {
  it('answers a preflight from an allowed origin with 204 and the CORS headers', async () => {
    const { handler, db } = setup();
    const res = await handler(chatRequest(undefined, { method: 'OPTIONS', headers: { 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } }));
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(res.headers.get('vary')).toContain('Origin');
    expect(res.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS');
    expect(res.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('content-type');
    expect(Number(res.headers.get('access-control-max-age'))).toBeGreaterThan(0);
    expect(db.calls).toHaveLength(0);
  });

  it('rejects a preflight from a disallowed or missing origin with 403 and no allow-origin', async () => {
    const { handler } = setup();
    for (const origin of ['https://evil.vercel.app', null]) {
      const res = await handler(chatRequest(undefined, { method: 'OPTIONS', origin }));
      expect(res.status).toBe(403);
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
      expect(res.headers.get('vary')).toContain('Origin');
    }
  });

  it('403s a disallowed origin (evil.vercel.app) with no CORS allow-origin and touches nothing', async () => {
    const { handler, db } = setup();
    const res = await handler(chatRequest(undefined, { origin: 'https://evil.vercel.app' }));
    expect(res.status).toBe(403);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(db.calls).toHaveLength(0);
  });

  it('403s a request without an Origin header (server-to-server callers are not served)', async () => {
    const { handler, db } = setup();
    const res = await handler(chatRequest(undefined, { origin: null }));
    expect(res.status).toBe(403);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(db.calls).toHaveLength(0);
  });

  it("allows the project's preview URL and echoes that exact origin (never *)", async () => {
    const { handler } = setup();
    const res = await handler(chatRequest(undefined, { origin: PREVIEW }));
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(PREVIEW);
    expect(res.headers.get('vary')).toContain('Origin');
    await res.text();
  });

  it('405s other methods (with Allow) and still carries CORS for an allowed origin', async () => {
    const { handler } = setup();
    const res = await handler(chatRequest(undefined, { method: 'GET' }));
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST, OPTIONS');
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
  });
});

describe('request validation', () => {
  it.each([
    ['malformed JSON', '{nope', 400],
    ['non-string message', { sessionId: SESSION, message: 5 }, 400],
    ['bad session id', { sessionId: 'abc', message: 'hi' }, 400],
    ['v1 session id', { sessionId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8', message: 'hi' }, 400],
    ['oversized body', { sessionId: SESSION, message: 'a'.repeat(6000) }, 413],
  ])('%s: rejected with its status, JSON error body, CORS for the allowed origin, no db call', async (_name, body, status) => {
    const { handler, db } = setup();
    const res = await handler(chatRequest(body));
    expect(res.status).toBe(status);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(db.calls).toHaveLength(0);
  });

  it('415s a wrong content type', async () => {
    const { handler } = setup();
    const res = await handler(chatRequest(JSON.stringify({ sessionId: SESSION, message: 'hi' }), { headers: { 'content-type': 'text/plain' } }));
    expect(res.status).toBe(415);
  });

  it('400s when the gateway sent no client IP, even with a spoofable X-Forwarded-For (no shared empty bucket)', async () => {
    const { handler, db } = setup();
    const res = await handler(chatRequest(undefined, { ip: null, headers: { 'x-forwarded-for': '1.2.3.4' } }));
    expect(res.status).toBe(400);
    expect(db.calls).toHaveLength(0);
  });
});

describe('identity', () => {
  it('hashes the gateway IP, never a client-supplied X-Forwarded-For, and only the hash reaches the db', async () => {
    const { handler, db } = setup();
    const res = await handler(chatRequest(undefined, { headers: { 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '9.9.9.9' } }));
    await res.text();
    expect(db.calls[0]).toMatchObject({ method: 'beginTurn' });
    const [session, ipHash] = db.calls[0]!.args as [string, string];
    expect(session).toBe(SESSION);
    expect(ipHash).toBe(await hashIp(GATEWAY_IP, TEST_ENV.IP_HASH_SALT));
    expect(ipHash).not.toBe(await hashIp('1.2.3.4', TEST_ENV.IP_HASH_SALT));
    const everything = JSON.stringify(db.calls);
    for (const ip of [GATEWAY_IP, '1.2.3.4', '9.9.9.9']) expect(everything).not.toContain(ip);
  });

  it('refuses to start without a salt (an unsalted IP hash is reversible)', () => {
    expect(() => createHandler({ ...setup().deps, env: { ...TEST_ENV, IP_HASH_SALT: '' } })).toThrow(/IP_HASH_SALT/);
  });
});

describe('SSE response and rejections', () => {
  it('returns the anti-buffering SSE headers', async () => {
    const { handler } = setup();
    const res = await handler(chatRequest());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-cache, no-store, no-transform');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    await res.text();
  });

  it.each([['', 'whitespace only (empty)'], ['   \n\t ', 'mixed whitespace'], ['\u200B\u200C\u2060\uFEFF', 'zero-width only']])(
    'blank message %j -> notice empty + done, beginTurn never called (%s)',
    async (message) => {
      const { handler, db } = setup();
      const { events } = await readEvents(await handler(chatRequest({ sessionId: SESSION, message })));
      expect(events).toEqual([
        { type: 'notice', kind: 'empty' },
        { type: 'done', complete: false, retryable: false, visitorMessages: 0 },
      ]);
      expect(db.count('beginTurn')).toBe(0);
    },
  );

  it('counts characters as code points on the trimmed message: 500 is fine, 501 is too_long', async () => {
    const cases: [string, boolean][] = [
      ['a'.repeat(500), true],
      ['a'.repeat(501), false],
      [`   ${'a'.repeat(500)}   `, true],
      ['😀'.repeat(500), true], // 1000 UTF-16 units, 500 code points
      ['😀'.repeat(501), false],
    ];
    for (const [message, admitted] of cases) {
      const { handler, db } = setup();
      const { events } = await readEvents(await handler(chatRequest({ sessionId: SESSION, message })));
      expect(db.count('beginTurn') === 1, message.slice(0, 8)).toBe(admitted);
      if (!admitted) expect(events).toEqual([{ type: 'notice', kind: 'too_long' }, { type: 'done', complete: false, retryable: false, visitorMessages: 0 }]);
    }
  });

  it.each(['not_ready', 'session_limit', 'rate_limited', 'busy'] as const)('beginTurn %s -> that notice then done; the turn runner and the model are never reached', async (notice) => {
    const runner = vi.fn(async () => {});
    const { handler, modelCalls, db } = setup({ db: makeFakeDb({}, { allowed: false, notice }), runner });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events[0]).toEqual({ type: 'notice', kind: notice });
    expect(done(events)).toMatchObject({ type: 'done', complete: false, retryable: false });
    expect(events).toHaveLength(2);
    expect(runner).not.toHaveBeenCalled();
    expect(modelCalls).toHaveLength(0);
    expect(db.calls.map((c) => c.method)).toEqual(['beginTurn']);
  });

  it('session_limit reports the cap as the visitor message count', async () => {
    const { handler } = setup({ db: makeFakeDb({}, { allowed: false, notice: 'session_limit' }) });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(done(events)).toMatchObject({ visitorMessages: LIMITS.sessionMax });
  });

  it('a beginTurn failure -> unavailable + retryable done, no model call, logged by step only', async () => {
    const secret = 'connection string postgres://user:pw@host/db';
    const { handler, modelCalls } = setup({ db: makeFakeDb({ beginTurn: async () => { throw new Error(secret); } }) });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events).toEqual([
      { type: 'notice', kind: 'unavailable' },
      { type: 'done', complete: false, retryable: true, visitorMessages: 0 },
    ]);
    expect(modelCalls).toHaveLength(0);
    const out = logged();
    expect(out.some((l) => l.includes('"chat.db_error"') && l.includes('"step":"begin_turn"'))).toBe(true);
    expect(out.join('\n')).not.toContain('postgres://');
  });

  it('every rejection ends with `done` and the stream closes (text() resolves)', async () => {
    const bodies: unknown[] = [{ sessionId: SESSION, message: ' ' }, { sessionId: SESSION, message: 'x'.repeat(501) }, { sessionId: SESSION, message: 'ok' }];
    for (const body of bodies) {
      const { handler } = setup({ db: makeFakeDb({}, { allowed: false, notice: 'busy' }) });
      const { events } = await readEvents(await handler(chatRequest(body)));
      expect(done(events)?.type).toBe('done');
    }
  });
});

describe('admitted path (the seam for Task 6.2)', () => {
  it('hands the runner everything admission produced; message is trimmed and today is the UTC date of deps.now()', async () => {
    const history = [{ role: 'user' as const, content: 'q' }, { role: 'assistant' as const, content: [{ type: 'text', text: 'a' }] }];
    let ctx: AdmittedTurn | undefined;
    const runner = async (c: AdmittedTurn) => {
      ctx = c;
      c.send({ type: 'done', complete: true, retryable: false, visitorMessages: c.visitorMessages });
    };
    const { handler, deps } = setup({ db: makeFakeDb({}, { allowed: true, visitorMessages: 6, nudge: true, versionId: VERSION, history }), runner });
    const { events } = await readEvents(await handler(chatRequest({ sessionId: SESSION, message: '  Hello there  ' })));
    expect(ctx).toMatchObject({ sessionId: SESSION, message: 'Hello there', today: '2026-11-17', versionId: VERSION, history, nudge: true, visitorMessages: 6 });
    expect(ctx?.anthropic).toBe(deps.anthropic);
    expect(ctx?.signal).toBeInstanceOf(AbortSignal);
    expect(events).toEqual([{ type: 'done', complete: true, retryable: false, visitorMessages: 6 }]);
    expect(logged().some((l) => l.includes('"chat.admitted"'))).toBe(true);
  });

  it('the 6.1 stub never fabricates an answer: unavailable + retryable done', async () => {
    const { handler, modelCalls } = setup();
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events).toEqual([
      { type: 'notice', kind: 'unavailable' },
      { type: 'done', complete: false, retryable: true, visitorMessages: ADMITTED.allowed ? ADMITTED.visitorMessages : -1 },
    ]);
    expect(modelCalls).toHaveLength(0);
  });

  it('a runner that throws, or returns without `done`, still ends the stream with unavailable + done', async () => {
    for (const runner of [async () => { throw new Error('boom: visitor said secret-text'); }, async () => {}]) {
      const { handler } = setup({ runner });
      const { events } = await readEvents(await handler(chatRequest({ sessionId: SESSION, message: 'secret-text' })));
      expect(events.at(-2)).toEqual({ type: 'notice', kind: 'unavailable' });
      expect(done(events)).toMatchObject({ type: 'done', complete: false, retryable: true });
      expect(logged().join('\n')).not.toContain('secret-text');
    }
  });

  it('a runner that already sent done is not followed by a second one', async () => {
    const runner = async (c: AdmittedTurn) => c.send({ type: 'done', complete: true, retryable: false, visitorMessages: 1 });
    const { handler } = setup({ runner });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events.filter((e) => e.type === 'done')).toHaveLength(1);
  });

  it('writes heartbeat comments while the runner is busy and stops them when it finishes', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    const runner = async (c: AdmittedTurn) => {
      await gate;
      c.send({ type: 'done', complete: true, retryable: false, visitorMessages: 1 });
    };
    const { handler } = setup({ runner });
    const res = await handler(chatRequest());
    const reader = res.body!.getReader();
    await vi.advanceTimersByTimeAsync(LIMITS.heartbeatMs);
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe(': ping\n\n');
    finish();
    await vi.advanceTimersByTimeAsync(0);
    let rest = '';
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      rest += new TextDecoder().decode(r.value);
    }
    expect(rest).toContain('"type":"done"');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['reader cancel', 'request signal'])('client disconnect (%s) aborts ctx.signal', async (how) => {
    const requestAbort = new AbortController();
    let ctx!: AdmittedTurn;
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    const runner = async (c: AdmittedTurn) => {
      ctx = c;
      await gate;
    };
    const { handler } = setup({ runner });
    const res = await handler(chatRequest(undefined, { signal: requestAbort.signal }));
    await vi.waitFor(() => expect(ctx).toBeDefined());
    expect(ctx.signal.aborted).toBe(false);
    if (how === 'reader cancel') await res.body!.cancel();
    else requestAbort.abort();
    await vi.waitFor(() => expect(ctx.signal.aborted).toBe(true));
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});

describe('identity: IPv6 and IPv4-mapped', () => {
  async function ipHashFor(ip: string) {
    const { handler, db } = setup();
    const res = await handler(chatRequest(undefined, { ip }));
    await res.text();
    return db.calls[0]?.args[1] as string | undefined;
  }

  it('equivalent spellings and addresses in one /64 share a hash; another /64 does not', async () => {
    const a = await ipHashFor('2001:db8:1:2::1');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await ipHashFor('2001:0DB8:0001:0002:0000:0000:0000:0001')).toBe(a);
    expect(await ipHashFor('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(a);
    expect(await ipHashFor('2001:db8:1:3::1')).not.toBe(a);
  });

  it('an IPv4-mapped IPv6 address hashes like the IPv4', async () => {
    expect(await ipHashFor('::ffff:203.0.113.7')).toBe(await hashIp('203.0.113.7', TEST_ENV.IP_HASH_SALT));
  });

  it('junk is a 400 with no db call, and no IP form is ever logged or passed on', async () => {
    const { handler, db } = setup();
    for (const ip of [':::', '1:2:3:4:5:6:7:8:9', '01.2.3.4']) {
      expect((await handler(chatRequest(undefined, { ip }))).status).toBe(400);
    }
    expect(db.calls).toHaveLength(0);
    const v6 = '2001:db8:1:2:aaaa:bbbb:cccc:dddd';
    const ok = setup();
    await (await ok.handler(chatRequest(undefined, { ip: v6 }))).text();
    expect(JSON.stringify(ok.db.calls)).not.toContain('2001:db8'); // only the hash reaches the db
    expect(logged().join('\n')).not.toContain('2001:db8');
    expect(logged().join('\n')).not.toContain(await hashIp('2001:db8:1:2::/64', TEST_ENV.IP_HASH_SALT));
  });
});

describe('sanitised message', () => {
  it('the runner gets the sanitised, trimmed text', async () => {
    let ctx: AdmittedTurn | undefined;
    const runner = async (c: AdmittedTurn) => {
      ctx = c;
      c.send({ type: 'done', complete: true, retryable: false, visitorMessages: 1 });
    };
    const { handler } = setup({ runner });
    await (await handler(chatRequest({ sessionId: SESSION, message: ' hi\u0000 there\uD800 ' }))).text();
    expect(ctx?.message).toBe('hi there\uFFFD');
  });

  it('a message that is blank only after sanitising is `empty`', async () => {
    const { handler, db } = setup();
    const { events } = await readEvents(await handler(chatRequest({ sessionId: SESSION, message: '\u0000\u0001 \u200E\u2800\r' })));
    expect(events[0]).toEqual({ type: 'notice', kind: 'empty' });
    expect(db.count('beginTurn')).toBe(0);
  });

  it('the 500-character limit counts the sanitised text', async () => {
    const ok = setup();
    await (await ok.handler(chatRequest({ sessionId: SESSION, message: 'a\u0000'.repeat(500) }))).text(); // 1000 raw, 500 real
    expect(ok.db.count('beginTurn')).toBe(1);
    const tooLong = setup();
    const { events } = await readEvents(await tooLong.handler(chatRequest({ sessionId: SESSION, message: 'a\u0000'.repeat(501) })));
    expect(events[0]).toEqual({ type: 'notice', kind: 'too_long' });
    expect(tooLong.db.count('beginTurn')).toBe(0);
  });
});

describe('done is last; the in-flight lock is always released', () => {
  it('after done, further events are dropped', async () => {
    const runner = async (c: AdmittedTurn) => {
      c.send({ type: 'done', complete: true, retryable: false, visitorMessages: 1 });
      c.send({ type: 'text', text: 'late' });
      c.send({ type: 'done', complete: false, retryable: true, visitorMessages: 2 });
    };
    const { handler } = setup({ runner });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events).toEqual([{ type: 'done', complete: true, retryable: false, visitorMessages: 1 }]);
  });

  it('a done that fails to send does not count as sent: the fallback still ends the stream', async () => {
    const runner = async (c: AdmittedTurn) => {
      c.send({ type: 'done', complete: true, retryable: false, visitorMessages: -1 }); // invalid: throws
    };
    const { handler } = setup({ runner });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events.at(-1)).toMatchObject({ type: 'done', retryable: true });
  });

  it('the 6.1 stub releases the lock (finish once) before it answers', async () => {
    const { handler, db } = setup();
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events.at(-1)?.type).toBe('done');
    expect(db.calls.map((c) => c.method)).toEqual(['beginTurn', 'finish']);
    expect(db.calls[1]?.args).toEqual([SESSION]);
  });

  it('a finish failure in the stub is logged by step and does not break the stream', async () => {
    const { handler } = setup({ db: makeFakeDb({ finish: async () => { throw new Error('secret db text'); } }) });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events.at(-1)).toMatchObject({ type: 'done', retryable: true });
    const out = logged().join('\n');
    expect(out).toContain('"step":"finish"');
    expect(out).not.toContain('secret db text');
  });

  it.each([
    ['throws', async () => { throw new Error('boom'); }],
    ['returns without done', async () => {}],
  ])('a runner that %s: the handler calls finish once', async (_n, runner) => {
    const { handler, db } = setup({ runner });
    await (await handler(chatRequest())).text();
    expect(db.count('finish')).toBe(1);
  });

  it('a runner that released the lock itself is not followed by a second finish', async () => {
    const runner = async (c: AdmittedTurn) => {
      await c.db.finish(c.sessionId);
      throw new Error('boom after finish');
    };
    const { handler, db } = setup({ runner });
    await (await handler(chatRequest())).text();
    expect(db.count('finish')).toBe(1);
  });

  it('nothing is finished when the request was never admitted', async () => {
    const { handler, db } = setup({ db: makeFakeDb({}, { allowed: false, notice: 'busy' }) });
    await (await handler(chatRequest())).text();
    expect(db.count('finish')).toBe(0);
    const failing = setup({ db: makeFakeDb({ beginTurn: async () => { throw new Error('x'); } }) });
    await (await failing.handler(chatRequest())).text();
    expect(failing.db.count('finish')).toBe(0);
  });
});

describe('docs cache', () => {
  it('fetches docs(v) once across two requests; a different version is a separate fetch', async () => {
    const versions = [VERSION, VERSION, '22222222-2222-4222-8222-222222222222'];
    let i = 0;
    const db = makeFakeDb({}, () => ({ ...ADMITTED, versionId: versions[i++]! } as typeof ADMITTED));
    const runner = async (c: AdmittedTurn) => {
      await c.db.docs(c.versionId);
      c.send({ type: 'done', complete: true, retryable: false, visitorMessages: 1 });
    };
    const { handler } = setup({ db, runner });
    for (let n = 0; n < 3; n++) await (await handler(chatRequest())).text();
    expect(db.calls.filter((c) => c.method === 'docs').map((c) => c.args[0])).toEqual([VERSION, '22222222-2222-4222-8222-222222222222']);
  });

  it('withDocsCache: concurrent callers share one fetch, other methods pass through, a failed fetch is not cached', async () => {
    let attempts = 0;
    const base = makeFakeDb({ docs: async () => { attempts++; if (attempts === 1) throw new Error('db down'); return []; } });
    const cached = withDocsCache(base);
    await expect(cached.docs('v')).rejects.toThrow('db down');
    await Promise.all([cached.docs('v'), cached.docs('v')]);
    await cached.docs('v');
    expect(attempts).toBe(2);
    await cached.finish(SESSION);
    expect(base.count('finish')).toBe(1);
  });
});

describe('logging', () => {
  it('never logs the IP, the IP hash or the message text, on any path', async () => {
    const hash = await hashIp(GATEWAY_IP, TEST_ENV.IP_HASH_SALT);
    const message = 'my-very-private-question';
    const dbs = [makeFakeDb(), makeFakeDb({}, { allowed: false, notice: 'rate_limited' }), makeFakeDb({ beginTurn: async () => { throw new Error(`${message} ${GATEWAY_IP}`); } })];
    for (const db of dbs) {
      const { handler } = setup({ db });
      await (await handler(chatRequest({ sessionId: SESSION, message }))).text();
    }
    await (await setup().handler(chatRequest({ sessionId: SESSION, message: '   ' }))).text();
    await setup().handler(chatRequest(undefined, { origin: 'https://evil.vercel.app', headers: { 'x-forwarded-for': '1.2.3.4' } }));
    const out = logged().join('\n');
    expect(out.length).toBeGreaterThan(0);
    for (const secret of [GATEWAY_IP, hash, message, '1.2.3.4', TEST_ENV.IP_HASH_SALT]) expect(out).not.toContain(secret);
    expect(out).toContain('"chat.rejected"');
  });
});

describe('portability', () => {
  it.each(['request.ts', 'sse.ts', 'handler.ts'])('%s uses no Deno globals, no node: imports and no console', (file) => {
    const text = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
    const src = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, ''); // comments may talk about Deno
    expect(src).not.toMatch(/\bDeno\b/);
    expect(src).not.toMatch(/from ['"]node:/);
    expect(src).not.toMatch(/\bconsole\./);
    expect(src).not.toMatch(/\bprocess\./);
    expect(src).not.toMatch(/^import (?!type)[^;]*@anthropic-ai\/sdk/m); // the SDK is a type-only import
  });
});
