// TEST ONLY: the chat function end to end. Real HTTP to `supabase functions serve chat` on the local Docker stack,
// the real SDK, the real PostgREST and SQL functions; only Anthropic is replaced (fakeAnthropic.ts replays recorded streams).
// SKIPPED unless SUPABASE_INTEGRATION is set (`pnpm test:integration` sets it). See ./README.md.
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ChatEventSchema, LIMITS } from '@portfolio/shared/chat';
import type { ChatEvent } from '@portfolio/shared/chat';
import { ALLOWED_ORIGIN, WORST_CASE_START_MS, chatFetch, parseSse, randomIp, sleep, sql, startHarness, stopActiveHarness, waitFor } from './harness.ts';
import type { ChatRequestOptions, Harness } from './harness.ts';

const SAFE_CITED_QUESTION = 'What was Alex role at Acme?';

describe.runIf(process.env['SUPABASE_INTEGRATION'])('chat function (integration, local Supabase, fake Anthropic)', () => {
  let h: Harness;

  // The hook timeout covers the harness's worst case (every command at its own limit), and `afterAll` stops whatever exists
  // even if `beforeAll` failed or timed out and `h` was never assigned.
  beforeAll(async () => {
    h = await startHarness({ log: (line) => console.info(`[integration] ${line}`) });
  }, WORST_CASE_START_MS + 30_000);

  afterAll(async () => {
    await stopActiveHarness();
  }, 420_000);

  beforeEach(async () => {
    h.fake.reset();
    await sql('truncate public.spend_entries');
  });

  afterEach(() => {
    // Every model request must have been scripted by the test that caused it.
    expect(h.fake.requests.filter((r) => r.unscripted)).toEqual([]);
  });

  /** One chat request, its whole SSE body parsed and every event validated against the shared schema. */
  async function chat(o: ChatRequestOptions = {}): Promise<{ response: Response; events: ChatEvent[] }> {
    const response = await chatFetch(h.functionUrl, o);
    const raw = await response.text();
    const events = parseSse(raw).map((event) => ChatEventSchema.parse(event));
    // Every stream ends with exactly one `done`, and it is the last event.
    expect(events.filter((e) => e.type === 'done')).toHaveLength(response.status === 200 ? 1 : 0);
    if (response.status === 200) expect(events.at(-1)?.type).toBe('done');
    return { response, events };
  }

  const kinds = (events: ChatEvent[]): string[] => events.map((e) => (e.type === 'notice' ? `notice:${e.kind}` : e.type === 'handoff' ? `handoff:${e.reason}` : e.type));
  const doneOf = (events: ChatEvent[]) => events.at(-1) as Extract<ChatEvent, { type: 'done' }>;

  const messageRows = (session: string) =>
    sql<{ role: string; complete: boolean; content: Array<{ type: string; text: string }>; corpus_version_id: string | null }>(
      `select role, complete, content, corpus_version_id from public.chat_messages where session_id = '${session}' order by id`,
    );
  const lockOf = async (session: string) => (await sql<{ in_flight_until: string | null }>(`select in_flight_until from public.chat_sessions where id = '${session}'`))[0]?.in_flight_until;
  const spendRows = () =>
    sql<{ status: string; reserved: number; actual: number | null }>(
      'select status, reserved_usd::float8 as reserved, actual_usd::float8 as actual from public.spend_entries order by created_at',
    );
  const monthSpend = async () => (await sql<{ v: number }>('select public.month_spend()::float8 as v'))[0]?.v;

  it('a cited answer streams text and citations, ends with done{complete:true} and leaves 2 messages and one settled spend row', async () => {
    const session = randomUUID();
    h.fake.script('cited');
    const { response, events } = await chat({ sessionId: session, message: SAFE_CITED_QUESTION });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect(events[0]?.type).toBe('text');
    const citations = events.filter((e) => e.type === 'citation');
    expect(citations.length).toBeGreaterThan(0);
    expect(events.some((e) => e.type === 'notice')).toBe(false);
    expect(doneOf(events)).toEqual({ type: 'done', complete: true, retryable: false, visitorMessages: 1 });
    expect(events.filter((e) => e.type === 'done')).toHaveLength(1);

    const rows = await messageRows(session);
    expect(rows.map((r) => [r.role, r.complete])).toEqual([['user', true], ['assistant', true]]);
    expect(rows[0]?.content).toEqual([{ type: 'text', text: SAFE_CITED_QUESTION }]);
    expect(rows.every((r) => r.corpus_version_id === h.versionId)).toBe(true);
    expect(rows[1]?.content.every((b) => b.type === 'text')).toBe(true);

    const spend = await spendRows();
    expect(spend).toHaveLength(1);
    expect(spend[0]?.status).toBe('settled');
    expect(spend[0]?.actual).toBeGreaterThan(0);
    expect(spend[0]?.actual).toBeLessThan(spend[0]?.reserved as number);
    expect(await monthSpend()).toBe(spend[0]?.actual);

    expect(await lockOf(session)).toBeNull();
    expect(h.fake.requests).toHaveLength(1);
    expect(h.fake.requests[0]?.path).toBe('/v1/messages');
    expect(h.fake.requests[0]?.json?.['stream']).toBe(true);
    expect(h.fake.requests[0]?.clientClosed).toBe(false); // a normal turn is not a hang-up
  });

  it('the nudge message carries the nudge and the message after the session limit is refused with session_limit without any model call', async () => {
    const session = randomUUID();
    const ip = randomIp();
    h.fake.script(...Array<'text_only'>(LIMITS.sessionMax).fill('text_only'));
    for (let n = 1; n <= LIMITS.sessionMax; n++) {
      const { events } = await chat({ sessionId: session, ip, message: `Question number ${n}` });
      expect(doneOf(events).complete).toBe(true);
      expect(events.some((e) => e.type === 'notice' && e.kind === 'nudge')).toBe(n === LIMITS.nudgeAt);
    }
    expect(h.fake.requests).toHaveLength(LIMITS.sessionMax);

    const { response, events } = await chat({ sessionId: session, ip, message: 'One more please' });
    expect(response.status).toBe(200);
    expect(kinds(events)).toEqual(['notice:session_limit', 'done']);
    expect(doneOf(events)).toMatchObject({ complete: false, retryable: false, visitorMessages: LIMITS.sessionMax });
    expect(h.fake.requests).toHaveLength(LIMITS.sessionMax); // the refused message never reached the model
    expect((await messageRows(session)).length).toBe(2 * LIMITS.sessionMax);
  });

  it('two concurrent requests in one session: one is busy, makes no model call and does not clear the other lock', async () => {
    const session = randomUUID();
    const ip = randomIp();
    h.fake.script('slow_start');
    const first = chat({ sessionId: session, ip, message: SAFE_CITED_QUESTION });
    try {
      await h.fake.waitForRequests(1); // the first request holds the lock and is waiting for the model
      expect(await lockOf(session)).not.toBeNull();

      const second = await chat({ sessionId: session, ip, message: 'And another thing' });
      expect(kinds(second.events)).toEqual(['notice:busy', 'done']);
      expect(doneOf(second.events).complete).toBe(false);
      expect(h.fake.requests).toHaveLength(1); // busy: no model call
      expect(await lockOf(session)).not.toBeNull(); // busy did not release the first request's lock
    } finally {
      h.fake.release(); // never leave the held model request waiting (also if an assertion above failed)
    }
    const { events } = await first;
    expect(doneOf(events)).toMatchObject({ complete: true, visitorMessages: 1 });
    expect(await lockOf(session)).toBeNull();
    expect((await messageRows(session)).map((r) => r.role)).toEqual(['user', 'assistant']); // only the first turn was stored
    expect(h.fake.requests).toHaveLength(1);
  });

  it('with the month already at the cap: spend_cap, and the fake model receives no request', async () => {
    await sql(`insert into public.spend_entries (month, reserved_usd, actual_usd, status)
               values (date_trunc('month', now() at time zone 'utc')::date, ${LIMITS.spendCapUsd}, ${LIMITS.spendCapUsd}, 'settled')`);
    const session = randomUUID();
    const { response, events } = await chat({ sessionId: session });

    expect(response.status).toBe(200);
    expect(kinds(events)).toEqual(['notice:spend_cap', 'done']);
    expect(doneOf(events)).toMatchObject({ complete: false, retryable: false });
    expect(h.fake.requests).toHaveLength(0);
    expect(await spendRows()).toHaveLength(1); // nothing was reserved
    expect(await monthSpend()).toBe(LIMITS.spendCapUsd);
    expect(await lockOf(session)).toBeNull();
  });

  it('a question not in the corpus: handoff card and exactly one unanswered_questions row with redacted text', async () => {
    const session = randomUUID();
    const question = 'Does Alex know the CEO of Initech? Mail me at jane.doe@example.org or call +1 415 555 0132';
    h.fake.script('handoff');
    const { events } = await chat({ sessionId: session, message: question });

    expect(events).toContainEqual({ type: 'handoff', reason: 'not_in_corpus' });
    expect(doneOf(events)).toMatchObject({ complete: true });

    const unanswered = await sql<{ question: string; status: string; corpus_version_id: string; source: string; reply: string; times: number }>(
      `select question, status, corpus_version_id, source, reply, times from public.unanswered_questions where session_id = '${session}'`,
    );
    expect(unanswered).toHaveLength(1);
    expect(unanswered[0]?.status).toBe('new');
    expect(unanswered[0]).toMatchObject({ source: 'not_in_corpus', times: 1 });
    expect(unanswered[0]?.reply.length).toBeGreaterThan(0);
    expect(unanswered[0]?.corpus_version_id).toBe(h.versionId);
    expect(unanswered[0]?.question).toContain('[email]');
    expect(unanswered[0]?.question).toContain('[phone]');
    expect(unanswered[0]?.question).not.toMatch(/@|example\.org|415|555/);

    const rows = await messageRows(session);
    expect(JSON.stringify(rows[0]?.content)).not.toMatch(/@|example\.org|415 555/); // the stored user turn is redacted too
  });

  it('a finished answer with no citation and no handoff gets the safety_net card', async () => {
    h.fake.script('text_only');
    const { events } = await chat({ message: 'Tell me something nice' });
    expect(kinds(events).at(-2)).toBe('handoff:safety_net');
    expect(doneOf(events)).toMatchObject({ complete: true, retryable: false });
  });

  it('a stream cut mid-answer: partial text, unavailable, done{complete:false, retryable:true}, reservation settled, next request works', async () => {
    const session = randomUUID();
    const ip = randomIp();
    h.fake.script('cut', 'text_only');
    const { events } = await chat({ sessionId: session, ip, message: SAFE_CITED_QUESTION });

    expect(events[0]?.type).toBe('text');
    expect(kinds(events).slice(-2)).toEqual(['notice:unavailable', 'done']);
    expect(doneOf(events)).toMatchObject({ complete: false, retryable: true });
    expect(kinds(events)).not.toContain('citation');

    const spend = await spendRows();
    expect(spend).toHaveLength(1);
    expect(spend[0]).toMatchObject({ status: 'settled' });
    expect(spend[0]?.actual).toBe(spend[0]?.reserved); // usage was not final: charged at the reservation, never released
    expect((await messageRows(session)).map((r) => [r.role, r.complete])).toEqual([['user', true], ['assistant', false]]);
    expect(await lockOf(session)).toBeNull();

    // The same session can go on, and the cut pair is not replayed to the model.
    const next = await chat({ sessionId: session, ip, message: 'Let me try again' });
    expect(doneOf(next.events)).toMatchObject({ complete: true });
    expect(h.fake.requests).toHaveLength(2);
    // documents + date line + the new question, no history: on the wire, neighbouring messages of one role are one message
    const messages = h.fake.requests[1]?.json?.['messages'] as Array<{ role: string; content: Array<{ type: string; text?: string }> }>;
    expect(messages.map((m) => m.role)).toEqual(['user']);
    const texts = messages[0]!.content.filter((b) => b.type === 'text').map((b) => b.text);
    expect(texts).toEqual([expect.stringContaining("Today's date:"), 'Let me try again']);
  });

  it('HTTP 529 before any event: reservation released (nothing charged), unavailable, retryable', async () => {
    const session = randomUUID();
    h.fake.script('overloaded');
    const { events } = await chat({ sessionId: session });

    expect(kinds(events)).toEqual(['notice:unavailable', 'done']);
    expect(doneOf(events)).toMatchObject({ complete: false, retryable: true });
    const spend = await spendRows();
    expect(spend).toHaveLength(1);
    expect(spend[0]).toMatchObject({ status: 'released', actual: null });
    expect(await monthSpend()).toBe(0);
    expect(h.fake.requests).toHaveLength(1);
    expect((await messageRows(session)).map((r) => [r.role, r.complete])).toEqual([['user', true], ['assistant', false]]);
    expect(await lockOf(session)).toBeNull();
  });

  it('turn 2 of a session sends a byte-identical system + tools + documents prefix and the cache markers', async () => {
    const session = randomUUID();
    const ip = randomIp();
    h.fake.script('cited', 'cited');
    expect(doneOf((await chat({ sessionId: session, ip, message: SAFE_CITED_QUESTION })).events).complete).toBe(true);
    expect(doneOf((await chat({ sessionId: session, ip, message: 'And what about Globex?' })).events).complete).toBe(true);
    expect(h.fake.requests).toHaveLength(2);

    const [one, two] = h.fake.requests.map((r) => r.json as { system: unknown; tools: unknown; messages: Array<{ role: string; content: Array<Record<string, unknown>> }> });
    // neighbouring messages of one role are one message: without history the documents, date and question are one
    expect(one?.messages.map((m) => m.role)).toEqual(['user']);
    expect(two?.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(JSON.stringify(two?.system)).toBe(JSON.stringify(one?.system));
    expect(JSON.stringify(two?.tools)).toBe(JSON.stringify(one?.tools));
    const docs = (one?.messages[0]?.content ?? []).filter((b) => b['type'] === 'document');
    expect(docs.length).toBeGreaterThan(1);
    for (const request of [one, two]) expect(JSON.stringify(request?.messages[0]?.content.slice(0, docs.length))).toBe(JSON.stringify(docs));

    // Bytes on the wire: everything up to the end of the last document (the cached prefix) is the same text.
    const prefixOf = (body: string): string => {
      const text = JSON.stringify(docs.at(-1));
      const at = body.indexOf(text);
      expect(at).toBeGreaterThan(0);
      return body.slice(0, at + text.length);
    };
    expect(prefixOf(h.fake.requests[1]?.body as string)).toBe(prefixOf(h.fake.requests[0]?.body as string));

    // Cache markers: one on the last document, one on the last block of the stored history, none on the new question.
    expect(docs.map((b) => b['cache_control'])).toEqual([...Array<undefined>(docs.length - 1).fill(undefined), { type: 'ephemeral' }]);
    expect(one?.messages[0]?.content.slice(docs.length).some((b) => 'cache_control' in b)).toBe(false);
    expect(two?.messages[0]?.content.slice(docs.length).some((b) => 'cache_control' in b)).toBe(false); // the stored question
    const lastHistory = two?.messages[1]?.content.at(-1);
    expect(lastHistory?.['cache_control']).toEqual({ type: 'ephemeral' });
    expect(two?.messages[2]?.content.some((b) => 'cache_control' in b)).toBe(false);
    expect(two?.messages[2]?.content.at(-1)).toEqual({ type: 'text', text: 'And what about Globex?' });
  });

  it('the 21st request from one IP in an hour is rate_limited; another IP is unaffected', async () => {
    // The hourly window is a UTC hour: do not straddle its boundary. The 21 requests take ~10 s, so with less than 45 s left
    // in the hour wait for the next one (a sleep of at most ~46 s, inside this test's timeout).
    const toNextHour = 3_600_000 - (Date.now() % 3_600_000);
    if (toNextHour < 45_000) await sleep(toNextHour + 1_000);

    const ip = randomIp();
    h.fake.script(...Array<'text_only'>(LIMITS.ipPerHour).fill('text_only'));
    for (let n = 1; n <= LIMITS.ipPerHour; n++) {
      const { events } = await chat({ ip, message: `Rate test ${n}` });
      expect(doneOf(events).complete).toBe(true);
    }
    const limited = await chat({ ip, message: 'Rate test 21' });
    expect(kinds(limited.events)).toEqual(['notice:rate_limited', 'done']);
    expect(doneOf(limited.events)).toMatchObject({ complete: false, retryable: false });
    expect(h.fake.requests).toHaveLength(LIMITS.ipPerHour);

    h.fake.script('text_only');
    const other = await chat({ ip: randomIp(), message: 'Hello from elsewhere' });
    expect(doneOf(other.events).complete).toBe(true);
  }, 180_000);

  describe('request rules (no model call is ever made)', () => {
    it('a disallowed origin gets 403 without an Allow-Origin header; a missing Origin too', async () => {
      const evil = await chatFetch(h.functionUrl, { origin: 'https://evil.example' });
      expect(evil.status).toBe(403);
      expect(evil.headers.get('access-control-allow-origin')).toBeNull();
      expect(await evil.json()).toEqual({ error: 'forbidden' });
      expect((await chatFetch(h.functionUrl, { origin: null })).status).toBe(403);
      expect(h.fake.requests).toHaveLength(0);
    });

    it('a wrong method gets 405, with the allowed origin echoed', async () => {
      const response = await chatFetch(h.functionUrl, { method: 'GET' });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toContain('POST');
      expect(response.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    });

    it('a preflight gets 204 with the exact origin and the allowed method and headers', async () => {
      const response = await chatFetch(h.functionUrl, { method: 'OPTIONS' });
      expect(response.status).toBe(204);
      expect(response.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
      expect(response.headers.get('access-control-allow-methods')).toContain('POST');
      expect(response.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('content-type');
    });

    it('a missing client IP header gets 400', async () => {
      const response = await chatFetch(h.functionUrl, { ip: null });
      expect(response.status).toBe(400);
      expect(h.fake.requests).toHaveLength(0);
    });

    it('a blank message is answered with the empty notice and a malformed body with 400', async () => {
      const { events } = await chat({ message: '   ' });
      expect(kinds(events)).toEqual(['notice:empty', 'done']);
      expect((await chatFetch(h.functionUrl, { body: '{not json' })).status).toBe(400);
      expect(h.fake.requests).toHaveLength(0);
    });
  });

  it('a visitor who hangs up mid-stream: the model request is closed, the answer is stored incomplete, the lock is released', async () => {
    const session = randomUUID();
    h.fake.script('stall_after_text');
    const controller = new AbortController();
    const response = await chatFetch(h.functionUrl, { sessionId: session, signal: controller.signal });
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    let seen = '';
    while (!seen.includes('"type":"text"')) {
      const { value, done } = await reader.read();
      if (done) throw new Error('the stream ended before any text');
      seen += new TextDecoder().decode(value);
    }
    controller.abort();
    await reader.cancel().catch(() => undefined);

    // The function noticed: it closed its request to the model...
    await waitFor('the model request to be closed by the function', () => h.fake.requests[0]?.clientClosed === true);
    // ... and still finished its bookkeeping after the visitor had gone.
    const rows = await waitFor('the incomplete turn to be stored', async () => {
      const found = await messageRows(session);
      return found.length === 2 ? found : false;
    });
    expect(rows.map((r) => [r.role, r.complete])).toEqual([['user', true], ['assistant', false]]);
    await waitFor('the lock to be released', async () => (await lockOf(session)) === null);
    const spend = await waitFor('the reservation to be settled', async () => {
      const found = await spendRows();
      return found.length === 1 && found[0]?.status === 'settled' ? found : false;
    });
    expect(spend[0]?.actual).toBe(spend[0]?.reserved);
  });

  it('every event of a full cited answer validates against ChatEventSchema', async () => {
    h.fake.script('cited');
    const response = await chatFetch(h.functionUrl, {});
    const frames = parseSse(await response.text());
    expect(frames.length).toBeGreaterThan(10);
    for (const frame of frames) expect(ChatEventSchema.safeParse(frame).success).toBe(true);
    expect((frames.at(-1) as { type: string }).type).toBe('done');
  });
});
