// The admitted turn end to end through the real handler: spend, the model call, streaming, persistence, failures.
// Every SSE event any test reads is parsed with ChatEventSchema (readEvents / parseSse).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { CHAT_CONFIG, LIMITS, buildMessagesRequest, costUsd, estimateTokens, systemPrompt, worstCaseUsd } from '@portfolio/shared/chat';
import type { ChatEvent, ChatProvider, StoredTurn } from '@portfolio/shared/chat';
import { createHandler } from './handler.ts';
import type { BeginTurnResult, Deps } from './handler.ts';
import { ADMITTED, SESSION, TEST_ENV, VERSION, chatRequest, fakeModel, makeFakeDb, parseSse, rawAnswer, readEvents, testDocs } from './testkit.ts';
import type { FakeDb, Step } from './testkit.ts';

const ADMIT = ADMITTED as Extract<BeginTurnResult, { allowed: true }>; // the testkit default is admitted
const NOW = new Date('2026-11-17T10:00:00.000Z');
const TODAY = '2026-11-17';
const fixture = (name: string): Step[] => JSON.parse(readFileSync(new URL(`../../../packages/shared/src/chat/__fixtures__/${name}.json`, import.meta.url), 'utf8')) as Step[];
const never = new Promise<void>(() => undefined);

function setup(o: { db?: FakeDb; steps?: Step[] | ((n: number) => Step[]); begin?: BeginTurnResult | (() => BeginTurnResult); now?: () => Date; waitUntil?: Deps['waitUntil'] } = {}) {
  const db = o.db ?? makeFakeDb({}, o.begin ?? ADMITTED);
  const model = fakeModel(o.steps ?? rawAnswer({ cite: 0 }));
  const deps: Deps = { db, provider: model.provider, now: o.now ?? (() => NOW), env: TEST_ENV, ...(o.waitUntil && { waitUntil: o.waitUntil }) };
  return { db, model, handler: createHandler(deps) };
}

let logSpy: MockInstance<typeof console.log>;
beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const logged = () => logSpy.mock.calls.map((c) => String(c[0])).join('\n');

const shape = (events: ChatEvent[]) =>
  events.map((e) => (e.type === 'notice' ? `notice:${e.kind}` : e.type === 'handoff' ? `handoff:${e.reason}` : e.type));
const textOf = (events: ChatEvent[]) => events.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
const doneOf = (events: ChatEvent[]) => events.at(-1) as Extract<ChatEvent, { type: 'done' }>;
const methods = (db: FakeDb) => db.calls.map((c) => c.method);
const saved = (db: FakeDb) => db.calls.filter((c) => c.method === 'saveTurn').map((c) => c.args[1] as StoredTurn & { versionId: string; complete: boolean });
/** What was saved for the owner to review, with the question. */
const savedGap = (db: FakeDb) => {
  const [, question, , context] = db.calls.find((c) => c.method === 'logUnanswered')?.args ?? [];
  return { question, ...(context as object) } as { question: string; source: string; previousQuestion: string | null; reply: string };
};
const settleArgs = (db: FakeDb) => db.calls.filter((c) => c.method === 'settle').map((c) => c.args as [string, number]);
const reservedAmount = (db: FakeDb) => db.calls.find((c) => c.method === 'reserve')?.args[0] as number;

/** Exactly one settle-or-release per successful reservation, never with a null/empty id; none without a reservation. */
function expectLedgerOnce(db: FakeDb, opts: { reserved?: boolean } = {}) {
  const reserved = opts.reserved ?? true;
  expect(db.count('settle') + db.count('release'), 'settle + release calls').toBe(reserved ? 1 : 0);
  for (const c of db.calls.filter((x) => x.method === 'settle' || x.method === 'release')) expect(typeof c.args[0] === 'string' && c.args[0] !== '').toBe(true);
}

const expectSettledAt = (db: FakeDb, usd: number) => {
  const [[id, amount]] = settleArgs(db) as [[string, number]];
  expect(id).toBe('reservation-1');
  expect(amount).toBeGreaterThanOrEqual(usd);
  expect(amount).toBeLessThan(usd + 2e-6);
};

describe('a successful turn', () => {
  it('streams the recorded cited answer, settles at the computed cost, saves the user and assistant turn, finishes, then sends done last', async () => {
    const { handler, db, model } = setup({ steps: fixture('cited-answer'), begin: { ...ADMIT, visitorMessages: 3 } });
    const { events, raw } = await readEvents(await handler(chatRequest({ sessionId: SESSION, message: 'What was the role at Acme?' })));
    expect(shape(events).filter((t) => t !== 'text' && t !== 'citation')).toEqual(['done']);
    expect(events.some((e) => e.type === 'citation')).toBe(true);
    expect(textOf(events).length).toBeGreaterThan(20);
    expect(doneOf(events)).toEqual({ type: 'done', complete: true, retryable: false, visitorMessages: 3 });
    expect(raw).not.toContain('safety_net'); // a cited answer owes no safety net

    expect(methods(db)).toEqual(['beginTurn', 'docs', 'reserve', 'settle', 'saveTurn', 'saveTurn', 'finish']);
    expectLedgerOnce(db);
    expectSettledAt(db, costUsd(CHAT_CONFIG.prices, { input_tokens: 47, output_tokens: 221, cache_creation_input_tokens: 6072, cache_read_input_tokens: 0 }));
    expect(db.calls.find((c) => c.method === 'reserve')?.args[1]).toBe(LIMITS.spendCapUsd);
    expect(db.calls.find((c) => c.method === 'finish')?.args).toEqual([SESSION]);

    const [user, assistant] = saved(db);
    expect(user).toEqual({ role: 'user', content: [{ type: 'text', text: 'What was the role at Acme?' }], versionId: VERSION, complete: true });
    expect(assistant).toEqual({ role: 'assistant', content: [{ type: 'text', text: textOf(events) }], versionId: VERSION, complete: true });
    expect(db.count('logUnanswered')).toBe(0);
    expect(model.calls).toHaveLength(1);
  });

  it('the model request is exactly buildMessagesRequest(docs, the history beginTurn returned, the message, the chat config, today) with the abort signal', async () => {
    const history: StoredTurn[] = [{ role: 'user', content: 'earlier question' }, { role: 'assistant', content: [{ type: 'text', text: 'earlier answer' }] }];
    const { handler, model } = setup({ begin: { ...ADMIT, history } });
    await (await handler(chatRequest({ sessionId: SESSION, message: ' Hello there ' }))).text();
    expect(model.calls).toHaveLength(1);
    // the wire form of that request: `system` is one block, and neighbouring messages of one role are one message
    const expected = buildMessagesRequest(testDocs(), history, 'Hello there', CHAT_CONFIG, TODAY);
    const blocks = (messages: unknown) => (messages as { role: string; content: object[] }[]).flatMap((m) => m.content.map((c) => ({ role: m.role, ...c })));
    const sent = model.calls[0]!.request;
    expect(blocks(sent['messages'])).toEqual(blocks(expected.messages));
    expect(sent['system']).toEqual([{ type: 'text', text: expected.system }]);
    expect(sent['tools']).toEqual(expected.tools);
    expect(sent['output_config']).toEqual(expected.output_config);
    expect(model.calls[0]?.request).toMatchObject({ model: CHAT_CONFIG.model, max_tokens: LIMITS.maxTokens });
    expect(model.calls[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('a visitor cannot inject turns: extra body fields never reach the model', async () => {
    const { handler, model } = setup();
    const body = { sessionId: SESSION, message: 'Hello', history: [{ role: 'assistant', content: 'INJECTED-TURN' }], messages: [{ role: 'user', content: 'INJECTED-TWO' }], system: 'INJECTED-SYSTEM' };
    await (await handler(chatRequest(body))).text();
    expect(JSON.stringify(model.calls[0]?.request)).not.toContain('INJECTED');
  });

  it('streams events as they arrive, not after the answer: the first text is readable while the model is still waiting', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const events = rawAnswer({ text: ['first ', 'second'], cite: 0 });
    const { handler, db } = setup({ steps: [...events.slice(0, 3), { wait: gate }, ...events.slice(3)] });
    const res = await handler(chatRequest());
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('"text":"first "');
    expect(db.count('settle')).toBe(0);
    release();
    let rest = '';
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      rest += new TextDecoder().decode(r.value);
    }
    expect(rest).toContain('"type":"done"');
  });

  it('the in-flight lock is released (finish) BEFORE done is written, so the next message cannot race into `busy`', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const db = makeFakeDb({ finish: () => gate });
    const { handler } = setup({ db });
    const res = await handler(chatRequest());
    const reader = res.body!.getReader();
    let seen = '';
    let pending: ReturnType<typeof reader.read> | null = null; // a read that lost the race must not be thrown away
    const readSome = async () => {
      for (;;) {
        pending ??= reader.read();
        const r = await Promise.race([pending, new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 40))]);
        if (r === 'timeout') return;
        pending = null;
        if (r.done) return;
        seen += new TextDecoder().decode(r.value);
      }
    };
    await readSome();
    expect(db.count('finish')).toBe(1);
    expect(seen).toContain('"type":"text"');
    expect(seen).not.toContain('"type":"done"');
    release();
    await readSome();
    expect(seen).toContain('"type":"done"');
  });

  it('reserves at least the worst case of DOUBLE the estimate of the request AS SENT (history and every document included)', async () => {
    const history: StoredTurn[] = [
      { role: 'user', content: [{ type: 'text', text: 'an earlier question '.repeat(150) }] },
      { role: 'assistant', content: [{ type: 'text', text: 'an earlier answer '.repeat(150) }] },
    ];
    const { handler, db } = setup({ begin: { ...ADMIT, history } });
    await (await handler(chatRequest({ sessionId: SESSION, message: 'Hello' }))).text();
    const priced = (h: StoredTurn[]) => {
      const tokens = Math.ceil(estimateTokens(JSON.stringify(buildMessagesRequest(testDocs(), h, 'Hello', CHAT_CONFIG, TODAY))) * 2);
      return Math.ceil(Number((worstCaseUsd(CHAT_CONFIG.prices, tokens, LIMITS.maxTokens) * 1e6).toFixed(6))) / 1e6;
    };
    expect(reservedAmount(db)).toBeGreaterThanOrEqual(priced(history));
    // a mutant that leaves the history out of the estimate reserves less: this test would catch it
    expect(priced([])).toBeLessThan(priced(history));
    expect(reservedAmount(db)).toBeGreaterThan(priced([]));
    // and more than the naive system prompt + document bodies + question estimate, doubled
    const naive = systemPrompt('Alex') + testDocs().map((d) => `${d.title}${d.body}`).join('') + 'Hello';
    expect(reservedAmount(db)).toBeGreaterThanOrEqual(worstCaseUsd(CHAT_CONFIG.prices, estimateTokens(naive) * 2, LIMITS.maxTokens));
  });

  it('a message at the limit reserves more than a half-length one (the estimate reads the question AS SENT)', async () => {
    const reserved = async (message: string) => {
      const { handler, db } = setup();
      await (await handler(chatRequest({ sessionId: SESSION, message }))).text();
      return reservedAmount(db);
    };
    const full = await reserved('word '.repeat(LIMITS.maxMessageChars / 5));
    const half = await reserved('word '.repeat(LIMITS.maxMessageChars / 10));
    expect(full).toBeGreaterThan(half);
  });

  it('a safety-net handoff (a finished answer with no citation) reaches the client and saves the question as a possible gap', async () => {
    const { handler, db } = setup({ steps: rawAnswer({ text: ['Hello! Ask me about Tan.'] }) });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(shape(events)).toEqual(['text', 'handoff:safety_net', 'done']);
    expect(savedGap(db)).toMatchObject({ source: 'no_sources', reply: 'Hello! Ask me about Tan.', previousQuestion: null });
  });
});

describe('persistence and the unanswered log', () => {
  it('stores the visitor text and the answer PII-redacted; the visitor still sees the raw answer and the model got the raw question', async () => {
    const { handler, db, model } = setup({ steps: rawAnswer({ text: ['Write to bob@example.com or call +1 415 555 2671.'], cite: 0 }) });
    const { events } = await readEvents(await handler(chatRequest({ sessionId: SESSION, message: 'Reach me at carol@example.org or +44 20 7946 0958' })));
    expect(textOf(events)).toContain('bob@example.com');
    const [user, assistant] = saved(db);
    const userText = JSON.stringify(user?.content);
    expect(userText).toContain('[email]');
    expect(userText).toContain('[phone]');
    expect(userText).not.toContain('carol@example.org');
    expect(userText).not.toContain('7946');
    const assistantText = JSON.stringify(assistant?.content);
    expect(assistantText).toContain('[email]');
    expect(assistantText).not.toContain('bob@example.com');
    expect(JSON.stringify(model.calls[0]?.request)).toContain('carol@example.org');
    expect(logged()).not.toContain('carol@example.org');
  });

  it('not_in_corpus handoff: logUnanswered(session, redacted question, version) after the turn is saved', async () => {
    const { handler, db } = setup({ steps: fixture('handoff') });
    const { events } = await readEvents(await handler(chatRequest({ sessionId: SESSION, message: 'Did Alex work at Google? Mail me: dan@example.com' })));
    expect(events.some((e) => e.type === 'handoff' && e.reason === 'not_in_corpus')).toBe(true);
    expect(methods(db)).toEqual(['beginTurn', 'docs', 'reserve', 'settle', 'saveTurn', 'saveTurn', 'logUnanswered', 'finish']);
    expect(db.calls.find((c) => c.method === 'logUnanswered')?.args.slice(0, 3)).toEqual([SESSION, 'Did Alex work at Google? Mail me: [email]', VERSION]);
    expect(savedGap(db)).toMatchObject({ source: 'not_in_corpus', previousQuestion: null });
    expectLedgerOnce(db);
  });

  it('the unanswered question is truncated to the max message length AFTER redaction (redaction can lengthen it)', async () => {
    const { handler, db } = setup({ steps: fixture('handoff') });
    const message = 'x@y.zz '.repeat(Math.floor(LIMITS.maxMessageChars / 7)).trim(); // just under the limit; "[email]" is one character longer than "x@y.zz"
    expect([...message].length).toBeLessThanOrEqual(LIMITS.maxMessageChars);
    await (await handler(chatRequest({ sessionId: SESSION, message }))).text();
    const question = db.calls.find((c) => c.method === 'logUnanswered')?.args[1] as string;
    expect([...question].length).toBeLessThanOrEqual(LIMITS.maxMessageChars);
    expect([...question].length).toBe(LIMITS.maxMessageChars);
    expect(question).not.toContain('@');
  });

  it.each([
    ['contact_request', rawAnswer({ cite: 0, handoff: 'contact_request' })],
    ['an uncited contact_request', rawAnswer({ text: ['Reach Alex directly.'], handoff: 'contact_request' })],
    ['a cited answer with no handoff', rawAnswer({ cite: 0 })],
  ])('%s: nothing is logged as unanswered', async (_n, steps) => {
    const { handler, db } = setup({ steps });
    await (await handler(chatRequest())).text();
    expect(db.count('logUnanswered')).toBe(0);
  });

  it('a judgement answer saves its question too: what the notes do not show may be a gap', async () => {
    const { handler, db } = setup({ steps: rawAnswer({ cite: 0, handoff: 'judgement' }) });
    await (await handler(chatRequest({ sessionId: SESSION, message: 'Is Alex a good fit to lead?' }))).text();
    expect(savedGap(db)).toMatchObject({ question: 'Is Alex a good fit to lead?', source: 'judgement' });
  });

  it('saves the question before this one and the reply, both redacted, and cuts a long reply', async () => {
    const history: StoredTurn[] = [
      { role: 'user', content: [{ type: 'text', text: 'an older question' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'an older answer' }] },
      { role: 'user', content: [{ type: 'text', text: 'Where did Alex work? I am eve@example.com' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'At Acme.' }] },
    ];
    const { handler, db } = setup({ begin: { ...ADMIT, history }, steps: rawAnswer({ text: [`Write to bob@example.com. ${'word '.repeat(LIMITS.savedReplyChars)}`] }) });
    await (await handler(chatRequest({ sessionId: SESSION, message: 'And what about there?' }))).text();
    const gap = savedGap(db);
    expect(gap.previousQuestion).toBe('Where did Alex work? I am [email]');
    expect(gap.reply.startsWith('Write to [email].')).toBe(true);
    expect([...gap.reply].length).toBe(LIMITS.savedReplyChars);
  });


  it('an incomplete answer is saved with complete:false (partial text) and a finished answer with complete:true', async () => {
    const events = rawAnswer({ text: ['partial ', 'text'] });
    const { handler, db } = setup({ steps: [...events.slice(0, 4), { throw: new Error('socket hang up') }] });
    await (await handler(chatRequest())).text();
    const [user, assistant] = saved(db);
    expect(user?.complete).toBe(true);
    expect(assistant).toMatchObject({ role: 'assistant', complete: false, content: [{ type: 'text', text: 'partial text' }] });
  });

  it('an answer with no text is still saved (content [], complete false) so the question is dropped from replayed history', async () => {
    const { handler, db } = setup({ steps: [{ throw: new Error('boom') }] });
    await (await handler(chatRequest())).text();
    expect(saved(db).map((t) => [t.role, t.complete, t.content])).toEqual([['user', true, [{ type: 'text', text: 'Hello' }]], ['assistant', false, []]]);
  });

  it('saveTurn failing after a full answer: the visitor still gets every word and done.complete:true; logged by step; the lock is released', async () => {
    const { handler, db } = setup({ db: makeFakeDb({ saveTurn: async () => { throw new Error('secret db text'); } }) });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(textOf(events)).toBe('Alex worked at Acme.');
    expect(doneOf(events)).toMatchObject({ complete: true, retryable: false });
    expect(shape(events)).not.toContain('notice:unavailable');
    expect(logged()).toContain('"step":"save_turn"');
    expect(logged()).not.toContain('secret db text');
    expect(db.count('saveTurn')).toBe(1); // the assistant row is not written without its user row
    expect(db.count('finish')).toBe(1);
    expectLedgerOnce(db);
  });

  it('logUnanswered failing is logged and swallowed; the answer and the saved turn are kept', async () => {
    const { handler, db } = setup({ db: makeFakeDb({ logUnanswered: async () => { throw new Error('nope'); } }), steps: fixture('handoff') });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(doneOf(events)).toMatchObject({ complete: true });
    expect(logged()).toContain('"step":"log_unanswered"');
    expect(db.count('saveTurn')).toBe(2);
    expect(db.count('finish')).toBe(1);
  });

  it('settle failing is swallowed and logged; the answer is kept and the turn is still saved', async () => {
    const { handler, db } = setup({ db: makeFakeDb({ settle: async () => { throw new Error('secret db text'); } }) });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(doneOf(events)).toMatchObject({ complete: true, retryable: false });
    expect(logged()).toContain('"step":"settle"');
    expect(db.count('settle')).toBe(1);
    expect(db.count('saveTurn')).toBe(2);
    expect(db.count('finish')).toBe(1);
  });

  it('a failing finish is logged and swallowed; done still follows', async () => {
    const { handler, db } = setup({ db: makeFakeDb({ finish: async () => { throw new Error('secret db text'); } }) });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(doneOf(events)).toMatchObject({ complete: true });
    expect(logged()).toContain('"step":"finish"');
    expect(db.count('finish')).toBe(1);
  });
});

describe('failures before the model call: unavailable, no model call', () => {
  it.each([
    ['docs', { docs: async () => { throw new Error('db down'); } }],
    ['docs (empty corpus)', { docs: async () => [] }],
    ['reserve', { reserve: async () => { throw new Error('db down'); } }],
  ])('%s fails -> unavailable + retryable done, no model call, nothing settled', async (step, overrides) => {
    const { handler, db, model } = setup({ db: makeFakeDb(overrides) });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events).toEqual([{ type: 'notice', kind: 'unavailable' }, { type: 'done', complete: false, retryable: true, visitorMessages: 1 }]);
    expect(model.calls).toHaveLength(0);
    expect(db.count('saveTurn')).toBe(0);
    expectLedgerOnce(db, { reserved: false });
    expect(db.count('finish')).toBe(1);
    expect(logged()).toContain('"chat.db_error"');
    expect(logged()).toContain(`"step":"${step.split(' ')[0]}"`);
    expect(logged()).not.toContain('db down');
  });

  it('reserve returning null -> notice spend_cap then done{complete:false, retryable:false}; no model call, no turn saved, lock released', async () => {
    const { handler, db, model } = setup({ db: makeFakeDb({ reserve: async () => null }) });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events).toEqual([{ type: 'notice', kind: 'spend_cap' }, { type: 'done', complete: false, retryable: false, visitorMessages: 1 }]);
    expect(model.calls).toHaveLength(0);
    expect(db.count('saveTurn')).toBe(0);
    expectLedgerOnce(db, { reserved: false });
    expect(db.count('finish')).toBe(1);
  });

  it('the nudge is not sent when the turn failed before the model', async () => {
    const { handler } = setup({ db: makeFakeDb({ reserve: async () => null }, { ...ADMIT, nudge: true, visitorMessages: 6 }) });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(shape(events)).toEqual(['notice:spend_cap', 'done']);
  });
});

describe('an incomplete model result (timeout, refusal, error, abort)', () => {
  it('partial text then a thrown stream error: the partial text, notice unavailable, done complete:false retryable:true; settled once at the RESERVED amount (usage not final)', async () => {
    const events = rawAnswer({ text: ['Alex ', 'worked ', 'at Acme'] });
    const { handler, db } = setup({ steps: [...events.slice(0, 5), { throw: new Error('socket hang up secret-xyz') }] });
    const out = await readEvents(await handler(chatRequest()));
    expect(shape(out.events)).toEqual(['text', 'text', 'text', 'notice:unavailable', 'done']);
    expect(textOf(out.events)).toBe('Alex worked at Acme');
    expect(doneOf(out.events)).toEqual({ type: 'done', complete: false, retryable: true, visitorMessages: 1 });
    expect(methods(db).filter((m) => m === 'settle' || m === 'release')).toEqual(['settle']);
    expect(settleArgs(db)).toEqual([['reservation-1', reservedAmount(db)]]);
    expect(logged()).not.toContain('secret-xyz');
    expect(db.count('finish')).toBe(1);
    expect(saved(db)[1]).toMatchObject({ complete: false });
  });

  it('a stream that dies before message_start (usage null) settles at the reserved amount; it never releases', async () => {
    const { handler, db } = setup({ steps: [{ throw: Object.assign(new Error('overloaded'), { status: 500 }) }] });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(shape(events)).toEqual(['notice:unavailable', 'done']);
    expect(db.count('release')).toBe(0);
    expect(settleArgs(db)).toEqual([['reservation-1', reservedAmount(db)]]);
  });

  it('an incomplete answer whose usage IS final (max_tokens) settles at the computed cost', async () => {
    const usage = { input_tokens: 100, cache_creation_input_tokens: 2000, output_tokens: 4096 };
    const { handler, db } = setup({ steps: rawAnswer({ usage, stopReason: 'max_tokens', cite: 0 }) });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(shape(events).slice(-2)).toEqual(['notice:unavailable', 'done']);
    expect(doneOf(events)).toMatchObject({ complete: false, retryable: true });
    expectSettledAt(db, costUsd(CHAT_CONFIG.prices, usage));
    expect(settleArgs(db)[0]?.[1]).toBeLessThan(reservedAmount(db));
  });

  it('a fallback model involved: the cost is unknown, settle at the reserved amount even though usage is final', async () => {
    const { handler, db } = setup({ steps: rawAnswer({ cite: 0, deltaUsage: { iterations: [{ type: 'message' }, { type: 'fallback_message' }] } }) });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(doneOf(events)).toMatchObject({ complete: true });
    expect(settleArgs(db)).toEqual([['reservation-1', reservedAmount(db)]]);
  });

  it('a computed cost ABOVE the reservation is settled at the computed cost', async () => {
    const usage = { input_tokens: 100, output_tokens: 5_000_000 };
    const { handler, db } = setup({ steps: rawAnswer({ usage, cite: 0 }) });
    await (await handler(chatRequest())).text();
    const computed = costUsd(CHAT_CONFIG.prices, usage);
    expect(computed).toBeGreaterThan(reservedAmount(db));
    expectSettledAt(db, computed);
  });

  it('a handoff already streamed does not suppress unavailable; done.complete is the model result', async () => {
    const events = rawAnswer({ cite: 0, handoff: 'judgement' });
    const cut = events.filter((e) => e.type !== 'message_stop'); // the stream ended without message_stop
    const { handler } = setup({ steps: cut });
    const { events: out } = await readEvents(await handler(chatRequest()));
    expect(shape(out)).toContain('handoff:judgement');
    expect(shape(out).slice(-2)).toEqual(['notice:unavailable', 'done']);
    expect(doneOf(out)).toMatchObject({ complete: false, retryable: true });
  });
});

describe('what a broken or unusual stream settles at', () => {
  const usage = { input_tokens: 100, cache_creation_input_tokens: 2000, output_tokens: 50 };
  const whole = () => rawAnswer({ usage, cite: 0 });
  const noStop = () => whole().filter((e) => e['type'] !== 'message_stop');
  const noDelta = () => noStop().filter((e) => e['type'] !== 'message_delta');

  it.each([
    ['a thrown error after the final usage', (): Step[] => [...noStop(), { throw: new Error('socket hang up') }]],
    ['a clean close after the final usage', (): Step[] => noStop()],
  ])('%s: incomplete, settled at the computed cost', async (_name, steps) => {
    const { handler, db } = setup({ steps: steps() });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(doneOf(events)).toMatchObject({ complete: false, retryable: true });
    expectSettledAt(db, costUsd(CHAT_CONFIG.prices, usage));
    expect(settleArgs(db)[0]?.[1]).toBeLessThan(reservedAmount(db));
    expectLedgerOnce(db);
  });

  it('a clean close without a final usage: incomplete, settled at the reserved amount, no safety net', async () => {
    const { handler, db } = setup({ steps: noDelta() });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(shape(events)).toEqual(['text', 'citation', 'notice:unavailable', 'done']);
    expect(settleArgs(db)).toEqual([['reservation-1', reservedAmount(db)]]);
    expectLedgerOnce(db);
  });

  it('a fallback content block: settled at the reserved amount even though usage is final', async () => {
    const fallback = { type: 'content_block_start', index: 5, content_block: { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } } };
    const events = whole();
    const { handler, db } = setup({ steps: [...events.slice(0, 1), fallback, ...events.slice(1)] });
    const { events: out } = await readEvents(await handler(chatRequest()));
    expect(doneOf(out)).toMatchObject({ complete: true });
    expect(settleArgs(db)).toEqual([['reservation-1', reservedAmount(db)]]);
    expectLedgerOnce(db);
  });
});

describe('a request refused before any billing releases the reservation (rejectedBeforeStream)', () => {
  const apiError = (status?: number) => Object.assign(new Error('secret api text'), status === undefined ? {} : { status });

  it.each([529, 429, 401, 503])('HTTP %i and no event: release ONCE, never settle; unavailable + incomplete row + done; finish once', async (status) => {
    const { handler, db, model } = setup({ steps: [{ throw: apiError(status) }] });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events).toEqual([{ type: 'notice', kind: 'unavailable' }, { type: 'done', complete: false, retryable: true, visitorMessages: 1 }]);
    expect(model.calls).toHaveLength(1);
    expect(db.count('release')).toBe(1);
    expect(db.count('settle')).toBe(0);
    expect(db.calls.find((c) => c.method === 'release')?.args).toEqual(['reservation-1']);
    expectLedgerOnce(db);
    expect(saved(db).map((t) => [t.role, t.complete, t.content])).toEqual([['user', true, [{ type: 'text', text: 'Hello' }]], ['assistant', false, []]]);
    expect(db.count('finish')).toBe(1);
    const out = logged();
    expect(out).not.toContain('secret api text');
    const done = out.split('\n').filter((l) => l.includes('"chat.done"')).map((l) => JSON.parse(l));
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ complete: false, costUsd: 0 });
  });

  it.each([
    ['HTTP 500', 500],
    ['HTTP 502', 502],
    ['HTTP 504', 504],
    ['HTTP 408', 408],
    ['HTTP 409', 409],
    ['no status (connection error, timeout)', undefined],
  ])('%s and no event: it might have been billed -> settle at the reserved amount, never release', async (_n, status) => {
    const { handler, db } = setup({ steps: [{ throw: apiError(status) }] });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(shape(events)).toEqual(['notice:unavailable', 'done']);
    expect(db.count('release')).toBe(0);
    expect(settleArgs(db)).toEqual([['reservation-1', reservedAmount(db)]]);
    expectLedgerOnce(db);
  });

  it('an error AFTER events were seen settles at the reserved amount whatever its status (never release)', async () => {
    const { handler, db } = setup({ steps: [...rawAnswer().slice(0, 3), { throw: apiError(529) }] });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(shape(events)).toEqual(['text', 'notice:unavailable', 'done']);
    expect(db.count('release')).toBe(0);
    expect(settleArgs(db)).toEqual([['reservation-1', reservedAmount(db)]]);
  });

  it('a provider that fails at once on its first read: a status-less error settles at reserved, a 401 releases; both once, with unavailable + done', async () => {
    for (const [status, ledger] of [[undefined, 'settle'], [401, 'release']] as const) {
      const db = makeFakeDb({}, ADMITTED);
      const provider: ChatProvider = { requestText: () => 'x', async *stream() { yield* []; throw apiError(status); } };
      const handler = createHandler({ db, provider, now: () => NOW, env: TEST_ENV });
      const { events } = await readEvents(await handler(chatRequest()));
      expect(shape(events)).toEqual(['notice:unavailable', 'done']);
      expect(db.count(ledger)).toBe(1);
      expectLedgerOnce(db);
      if (ledger === 'settle') expect(settleArgs(db)).toEqual([['reservation-1', reservedAmount(db)]]);
      expect(db.count('finish')).toBe(1);
    }
  });

  it('a release failure is swallowed and logged; the visitor still gets unavailable + done', async () => {
    const { handler, db } = setup({ db: makeFakeDb({ release: async () => { throw new Error('secret db text'); } }), steps: [{ throw: apiError(529) }] });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(shape(events)).toEqual(['notice:unavailable', 'done']);
    expect(logged()).toContain('"step":"release"');
    expect(logged()).not.toContain('secret db text');
    expect(db.count('release')).toBe(1);
  });
});

describe('waitUntil seam (the Edge runtime must not kill the turn after the visitor leaves)', () => {
  it('is called exactly once per request that reaches the stream, with a promise that never rejects and ends after settle, save and finish', async () => {
    const seen: Promise<unknown>[] = [];
    const { handler, db } = setup({ waitUntil: (p) => void seen.push(p) });
    await (await handler(chatRequest())).text();
    expect(seen).toHaveLength(1);
    await expect(seen[0]).resolves.toBeUndefined();
    expect(db.count('settle')).toBe(1);
    expect(db.count('saveTurn')).toBe(2);
    expect(db.count('finish')).toBe(1);
  });

  it('is not called for requests refused before the stream (origin, method, preflight, body, client ip)', async () => {
    const waitUntil = vi.fn();
    const { handler } = setup({ waitUntil });
    await handler(chatRequest(undefined, { origin: 'https://evil.vercel.app' }));
    await handler(chatRequest(undefined, { method: 'OPTIONS' }));
    await handler(chatRequest(undefined, { method: 'GET' }));
    await handler(chatRequest('not json', { headers: { 'content-type': 'text/plain' } }));
    await handler(chatRequest(undefined, { ip: null }));
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it('after the visitor disconnects, the registered promise is still pending until settle, save and finish have run', async () => {
    const seen: Promise<unknown>[] = [];
    const events = rawAnswer({ text: ['Alex ', 'worked '] });
    const { handler, db } = setup({ steps: [...events.slice(0, 4), { wait: never }], waitUntil: (p) => void seen.push(p) });
    const res = await handler(chatRequest());
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(seen).toHaveLength(1);
    await seen[0];
    expect(db.count('settle')).toBe(1);
    expect(db.count('saveTurn')).toBe(2);
    expect(db.count('finish')).toBe(1);
  });

  it('never rejects, even when the runner throws or finish fails', async () => {
    const seen: Promise<unknown>[] = [];
    let calls = 0;
    const { handler } = setup({ db: makeFakeDb({ finish: async () => { throw new Error('x'); } }), now: () => { if (++calls > 1) throw new Error('clock'); return NOW; }, waitUntil: (p) => void seen.push(p) });
    await (await handler(chatRequest())).text();
    await expect(seen[0]).resolves.toBeUndefined();
  });

  it('a throwing waitUntil does not break the request', async () => {
    const { handler } = setup({ waitUntil: () => { throw new Error('no runtime'); } });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(doneOf(events)).toMatchObject({ complete: true });
  });

  it('works without a waitUntil (tests, local runs)', async () => {
    const { handler } = setup();
    expect(doneOf((await readEvents(await handler(chatRequest()))).events)).toMatchObject({ complete: true });
  });
});

describe('the corpus cache does not pin an empty corpus', () => {
  it('an empty docs() result is not cached: the next request fetches again and is answered', async () => {
    let n = 0;
    const db = makeFakeDb({ docs: async () => (n++ === 0 ? [] : testDocs()) }, ADMITTED);
    const { handler, model } = setup({ db });
    const first = await readEvents(await handler(chatRequest()));
    expect(shape(first.events)).toEqual(['notice:unavailable', 'done']);
    expect(model.calls).toHaveLength(0);
    const second = await readEvents(await handler(chatRequest()));
    expect(doneOf(second.events)).toMatchObject({ complete: true });
    expect(db.count('docs')).toBe(2);
    const third = await readEvents(await handler(chatRequest()));
    expect(doneOf(third.events)).toMatchObject({ complete: true });
    expect(db.count('docs')).toBe(2); // a non-empty corpus IS cached
  });
});

describe('nudge and event order', () => {
  it('the nudge message (LIMITS.nudgeAt): text/citation -> nudge -> done, the nudge after the answer', async () => {
    const { handler } = setup({ begin: { ...ADMIT, visitorMessages: LIMITS.nudgeAt, nudge: true } });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(shape(events)).toEqual(['text', 'citation', 'notice:nudge', 'done']);
    expect(doneOf(events).visitorMessages).toBe(LIMITS.nudgeAt);
  });

  it('the 7th message: no nudge', async () => {
    const { handler } = setup({ begin: { ...ADMIT, visitorMessages: LIMITS.nudgeAt + 1, nudge: false } });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(shape(events)).toEqual(['text', 'citation', 'done']);
  });

  it('on a failed nudge-message answer the order is nudge -> unavailable -> done, and retryable follows unavailable only', async () => {
    const { handler } = setup({ steps: [...rawAnswer().slice(0, 3), { throw: new Error('x') }], begin: { ...ADMIT, visitorMessages: 6, nudge: true } });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(shape(events)).toEqual(['text', 'notice:nudge', 'notice:unavailable', 'done']);
    expect(doneOf(events)).toMatchObject({ complete: false, retryable: true });
  });

  it('done is the only last event: nothing (citation, handoff, notice) follows it', async () => {
    for (const steps of [rawAnswer({ cite: 0, handoff: 'contact_request' }), fixture('cited-answer'), fixture('handoff'), rawAnswer({ text: ['Hi'] })]) {
      const { handler } = setup({ steps });
      const { events } = await readEvents(await handler(chatRequest()));
      expect(events.filter((e) => e.type === 'done')).toHaveLength(1);
      expect(events.at(-1)?.type).toBe('done');
    }
  });
});

describe('client disconnect', () => {
  const partial = () => {
    const events = rawAnswer({ text: ['Alex ', 'worked '] });
    return [...events.slice(0, 4), { wait: never }];
  };

  it.each(['reader cancel', 'request signal'])('%s mid-answer: the model call is aborted, the partial turn is settled once and saved incomplete, finish runs once', async (how) => {
    const requestAbort = new AbortController();
    const { handler, db, model } = setup({ steps: partial() });
    const res = await handler(chatRequest(undefined, { signal: requestAbort.signal }));
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('"text":"Alex "');
    if (how === 'reader cancel') await reader.cancel();
    else requestAbort.abort();
    await vi.waitFor(() => expect(db.count('finish')).toBe(1));
    expect(model.calls[0]?.signal?.aborted).toBe(true);
    expect(methods(db).filter((m) => m === 'settle' || m === 'release')).toEqual(['settle']);
    expect(settleArgs(db)).toEqual([['reservation-1', reservedAmount(db)]]); // usage was not final: the reservation
    expect(saved(db)[1]).toMatchObject({ role: 'assistant', complete: false, content: [{ type: 'text', text: 'Alex ' }] });
    expect(logged()).toContain('"chat.client_abort"');
    expectLedgerOnce(db);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(db.count('finish')).toBe(1);
  });

  it('after a reader cancel nothing more is written for that visitor (the rest of the answer is dropped, no error)', async () => {
    let more!: () => void;
    const gate = new Promise<void>((r) => (more = r));
    const events = rawAnswer({ text: ['one ', 'two ', 'three'] });
    const { handler, db } = setup({ steps: [...events.slice(0, 3), { wait: gate }, ...events.slice(3)] });
    const res = await handler(chatRequest());
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel();
    more(); // the model keeps talking after the visitor left
    await vi.waitFor(() => expect(db.count('finish')).toBe(1));
    expect(db.count('saveTurn')).toBe(2);
    expectLedgerOnce(db);
  });

  it('an abort while docs are loading: no reservation, no model call, no turn saved, finish once', async () => {
    const requestAbort = new AbortController();
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const db = makeFakeDb({ docs: async () => { await gate; return testDocs(); } });
    const { handler, model } = setup({ db });
    const res = await handler(chatRequest(undefined, { signal: requestAbort.signal }));
    await vi.waitFor(() => expect(db.count('docs')).toBe(1));
    requestAbort.abort();
    open();
    await res.text();
    expect(model.calls).toHaveLength(0);
    expect(db.count('reserve')).toBe(0);
    expect(db.count('saveTurn')).toBe(0);
    expect(db.count('finish')).toBe(1);
    expectLedgerOnce(db, { reserved: false });
  });

  it('an abort while the reservation is in flight: the model is never called and the reservation is RELEASED once (provably never billed)', async () => {
    const requestAbort = new AbortController();
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const db = makeFakeDb({ reserve: async () => { await gate; return 'res-9'; } });
    const { handler, model } = setup({ db });
    const res = await handler(chatRequest(undefined, { signal: requestAbort.signal }));
    await vi.waitFor(() => expect(db.count('reserve')).toBe(1));
    requestAbort.abort();
    open();
    await res.text();
    expect(model.calls).toHaveLength(0);
    expect(db.calls.filter((c) => c.method === 'release').map((c) => c.args)).toEqual([['res-9']]);
    expect(db.count('settle')).toBe(0);
    expect(db.count('saveTurn')).toBe(0);
    expect(db.count('finish')).toBe(1);
  });
});

describe('heartbeat', () => {
  it('writes `: ping` comments while the model is silent for more than 5 s and stops them when the stream closes', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const events = rawAnswer({ cite: 0 });
    const { handler } = setup({ steps: [...events.slice(0, 2), { wait: gate }, ...events.slice(2)] });
    const res = await handler(chatRequest());
    const reader = res.body!.getReader();
    await vi.advanceTimersByTimeAsync(LIMITS.heartbeatMs * 2 + 100);
    let raw = '';
    for (let i = 0; i < 2; i++) raw += new TextDecoder().decode((await reader.read()).value);
    expect(raw.split(': ping\n\n').length - 1).toBeGreaterThanOrEqual(2);
    release();
    await vi.advanceTimersByTimeAsync(10);
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      raw += new TextDecoder().decode(r.value);
    }
    const { events: out } = parseSse(raw);
    expect(out.at(-1)?.type).toBe('done');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('every admitted path calls finish exactly once, and never for a request that was not admitted', () => {
  it('a thrown error inside the turn: unavailable + done, finish once, nothing reserved', async () => {
    let calls = 0;
    const { handler, db } = setup({ now: () => { if (++calls > 1) throw new Error('clock exploded'); return NOW; } });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(shape(events)).toEqual(['notice:unavailable', 'done']);
    expect(doneOf(events)).toMatchObject({ complete: false, retryable: true, visitorMessages: 1 });
    expect(db.count('finish')).toBe(1);
    expect(db.count('reserve')).toBe(0);
    expect(logged()).not.toContain('clock exploded');
  });

  it.each([
    ['empty message', { sessionId: SESSION, message: '  ' }, ADMITTED],
    ['too long', { sessionId: SESSION, message: 'x'.repeat(LIMITS.maxMessageChars + 1) }, ADMITTED],
    ['busy', undefined, { allowed: false, notice: 'busy' } as const],
    ['rate_limited', undefined, { allowed: false, notice: 'rate_limited' } as const],
    ['session_limit', undefined, { allowed: false, notice: 'session_limit' } as const],
    ['not_ready', undefined, { allowed: false, notice: 'not_ready' } as const],
  ])('%s: finish is never called, nothing is reserved, the model is not called', async (_n, body, begin) => {
    const { handler, db, model } = setup({ begin });
    await (await handler(chatRequest(body))).text();
    expect(db.count('finish')).toBe(0);
    expect(db.count('reserve')).toBe(0);
    expect(model.calls).toHaveLength(0);
  });

  it('a beginTurn failure: finish is never called (the lock was never taken)', async () => {
    const { handler, db } = setup({ db: makeFakeDb({ beginTurn: async () => { throw new Error('x'); } }) });
    await (await handler(chatRequest())).text();
    expect(db.count('finish')).toBe(0);
  });

  it('two overlapping requests for one session: the second gets `busy`, no model call, and does not call finish', async () => {
    let n = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const events = rawAnswer({ cite: 0 });
    const { handler, db, model } = setup({
      steps: [...events.slice(0, 3), { wait: gate }, ...events.slice(3)],
      begin: () => (n++ === 0 ? ADMITTED : { allowed: false, notice: 'busy' }),
    });
    const first = handler(chatRequest());
    await vi.waitFor(() => expect(model.calls).toHaveLength(1));
    const second = await readEvents(await handler(chatRequest()));
    expect(second.events).toEqual([{ type: 'notice', kind: 'busy' }, { type: 'done', complete: false, retryable: false, visitorMessages: 0 }]);
    expect(model.calls).toHaveLength(1);
    expect(db.count('finish')).toBe(0); // the first request still holds the lock
    release();
    const firstEvents = await readEvents(await first);
    expect(doneOf(firstEvents.events)).toMatchObject({ complete: true });
    expect(db.count('finish')).toBe(1);
    expect(db.count('reserve')).toBe(1);
    expectLedgerOnce(db);
  });
});

describe('exactly one settle-or-release per reservation, on every path', () => {
  const partialThrow = (): Step[] => [...rawAnswer().slice(0, 3), { throw: new Error('boom') }];
  it.each<[string, Parameters<typeof setup>[0], boolean]>([
    ['full answer', {}, true],
    ['recorded cited answer', { steps: fixture('cited-answer') }, true],
    ['recorded handoff answer', { steps: fixture('handoff') }, true],
    ['partial then error', { steps: partialThrow() }, true],
    ['immediate error', { steps: [{ throw: new Error('x') }] }, true],
    ['model never starts streaming (idle stall ends by throw)', { steps: [{ throw: Object.assign(new Error('timeout'), { name: 'APIConnectionTimeoutError' }) }] }, true],
    ['settle throws', { db: makeFakeDb({ settle: async () => { throw new Error('x'); } }) }, true],
    ['saveTurn throws', { db: makeFakeDb({ saveTurn: async () => { throw new Error('x'); } }) }, true],
    ['logUnanswered throws', { db: makeFakeDb({ logUnanswered: async () => { throw new Error('x'); } }), steps: fixture('handoff') }, true],
    ['finish throws', { db: makeFakeDb({ finish: async () => { throw new Error('x'); } }) }, true],
    ['spend cap', { db: makeFakeDb({ reserve: async () => null }) }, false],
    ['reserve throws', { db: makeFakeDb({ reserve: async () => { throw new Error('x'); } }) }, false],
    ['docs throws', { db: makeFakeDb({ docs: async () => { throw new Error('x'); } }) }, false],
  ])('%s', async (_name, opts, reserved) => {
    const { handler, db } = setup(opts);
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events.at(-1)?.type).toBe('done');
    expectLedgerOnce(db, { reserved });
    expect(db.count('finish')).toBe(1);
    expect(db.count('reserve')).toBeLessThanOrEqual(1);
  });
});

describe('logging', () => {
  it('logs one chat.done per turn with the outcome and the settled cost, and never the question, the answer or an id', async () => {
    const { handler } = setup({ steps: rawAnswer({ text: ['top-secret-answer'], cite: 0 }) });
    await (await handler(chatRequest({ sessionId: SESSION, message: 'top-secret-question' }))).text();
    const out = logged();
    const lines = out.split('\n').filter((l) => l.includes('"chat.done"'));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ event: 'chat.done', complete: true, inputTokens: 100, outputTokens: 50 });
    expect(JSON.parse(lines[0]!).costUsd).toBeGreaterThan(0);
    expect(out).not.toContain('top-secret');
    expect(out).not.toContain('reservation-1');
  });
});

describe('portability and storage rules', () => {
  it.each(['spend.ts', 'turn.ts', 'util.ts'])('%s uses no Deno globals, no node: imports, no console, and never reads back an insert', (file) => {
    const text = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
    const src = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
    expect(src).not.toMatch(/\bDeno\b/);
    expect(src).not.toMatch(/from ['"]node:/);
    expect(src).not.toMatch(/\bconsole\./);
    expect(src).not.toMatch(/\.select\(/); // chat_messages is insert-only for the service role: never read an insert back
    expect(src).not.toMatch(/^import (?!type)[^;]*@ai-sdk\//m);
  });
});
