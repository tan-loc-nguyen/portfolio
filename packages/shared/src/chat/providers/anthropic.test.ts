// The Claude adapter against the ChatProvider contract; what it makes of each event is also covered by stream.test.ts.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import type { CorpusDoc } from '../../corpus/schema';
import type { ModelConfig } from '../../model';
import { CHAT_CONFIG } from '../config';
import type { ChatConfig } from '../config';
import { buildMessagesRequest, handoffTool, systemPrompt } from '../prompt';
import { translateStream } from '../stream';
import { anthropicMapper, claudeCallOptions } from './anthropic';
import { claude, claudeModel, fakeFetch, partsOf, runTurn, sse } from './testkit';
import type { ProviderPart, TurnInput } from './types';

const docs = [
  {
    slug: 'profile',
    type: 'profile',
    title: 'Profile',
    url: null,
    frontmatter: { type: 'profile', title: 'Profile', name: 'Alex', tagline: 't', email: 'a@example.com', links: { github: 'https://github.com/a', linkedin: 'https://linkedin.com/in/a' }, example_questions: ['q'] },
    body: 'Body.',
  },
] satisfies CorpusDoc[];
const input: TurnInput = { docs, history: [], question: 'q', today: '2026-11-17', config: CHAT_CONFIG };

const textStart = { type: 'content_block_start', index: 0, content_block: { type: 'text' } };
const blockStop = { type: 'content_block_stop', index: 0 };

describe('anthropicMapper', () => {
  it('gives at least one part for every event, so each one resets the idle timer and counts as the stream starting', () => {
    const map = anthropicMapper();
    const quiet = [
      null,
      { type: 'brand_new_event' },
      { type: 'message_start' },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'x' } },
      blockStop,
    ];
    for (const event of quiet) expect(map(event), JSON.stringify(event)).toEqual([{ type: 'activity' }]);
  });

  it('opens and closes text blocks only', () => {
    const map = anthropicMapper();
    expect(map(textStart)).toEqual([{ type: 'text_start' }]);
    expect(map(blockStop)).toEqual([{ type: 'text_end' }]);
    expect(map(blockStop)).toEqual([{ type: 'activity' }]);
  });

  it('puts a fallback before the final usage of the same event: a cost is never taken as known without it', () => {
    const parts = anthropicMapper()({ type: 'message_delta', delta: {}, usage: { output_tokens: 5, iterations: [{ type: 'fallback_message' }] } });
    expect(parts).toEqual([{ type: 'fallback' }, { type: 'usage', usage: { input_tokens: 0, output_tokens: 5 }, final: true }]);
  });

  it.each([
    ['end_turn', true],
    ['max_tokens', false],
    [null, false],
  ])('ends only at message_stop: stop reason %s is finished %s', (reason, finished) => {
    const map = anthropicMapper();
    expect(map({ type: 'message_delta', delta: { stop_reason: reason } }).map((p) => p.type)).not.toContain('end');
    expect(map({ type: 'message_stop' })).toEqual([{ type: 'end', finished }]);
  });
});

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('fetch', () => {
    throw new Error('a real network call');
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const frame = (event: { type: string } & Record<string, unknown>) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
const messageStart = { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: 1 } } };
const piece = (text: string) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
const citation = { type: 'content_block_delta', index: 0, delta: { type: 'citations_delta', citation: { type: 'char_location', cited_text: 'x', document_index: 0 } } };
const messageDelta = { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } };
const messageStop = { type: 'message_stop' };
const errorEvent = { type: 'error', error: { type: 'overloaded_error', message: 'echo marker-7731' } };
const unreadable = 'event: content_block_delta\ndata: {not json marker-7731\n\n';
const upToDelta = [messageStart, textStart, citation, piece('Alex.'), blockStop, messageDelta].map(frame).join('');
const whole = upToDelta + frame(messageStop);
const turn: TurnInput = { ...input, question: 'visitor question marker-7731', config: { ...CHAT_CONFIG, provider: 'anthropic' } };
const adapter = (respond: () => Response) => claude(fakeFetch(respond).fetch);

async function thrownBy(respond: () => Response): Promise<{ parts: ProviderPart[]; error: unknown }> {
  const parts: ProviderPart[] = [];
  try {
    for await (const part of adapter(respond).stream(turn, new AbortController().signal)) parts.push(part);
  } catch (error) {
    return { parts, error };
  }
  return { parts, error: undefined };
}

describe('anthropicProvider', () => {
  it('requestText is the request prompt.ts builds', () => {
    expect(adapter(() => sse(whole)).requestText(turn)).toBe(JSON.stringify(buildMessagesRequest(docs, [], turn.question, turn.config, turn.today)));
  });

  it('calls nothing before the first read', async () => {
    const fake = fakeFetch(() => sse(whole));
    claude(fake.fetch).stream(turn, new AbortController().signal);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(fake.sent).toHaveLength(0);
  });

  it('throws at once for a request that cannot be built', () => {
    const fake = fakeFetch(() => sse(whole));
    expect(() => claude(fake.fetch).stream({ ...turn, today: '2026-02-30' }, new AbortController().signal)).toThrow(/today/);
    expect(fake.sent).toHaveLength(0);
  });
});

// each of these goes red when its rule is taken out of the adapter
describe('the rules over the AI SDK (each one protects spend, citations or what is stored)', () => {
  it('rule 1: a status only for a real non-2xx reply, and a rethrown error that holds nothing else', async () => {
    const refusedByHttp = await thrownBy(() => new Response('{"type":"error","error":{"type":"overloaded_error","message":"echo marker-7731"}}', { status: 529 }));
    expect((refusedByHttp.error as { status?: unknown }).status).toBe(529);
    // the SDK invents 529 for this one, which was accepted and may be billed
    const insideA200 = await thrownBy(() => sse(frame(errorEvent)));
    expect((insideA200.error as { status?: unknown }).status).toBeUndefined();
    for (const { error } of [refusedByHttp, insideA200, await thrownBy(() => sse(whole.slice(0, 40), { cut: true }))]) {
      expect((error as Error).message).toBe('model call failed');
      expect((error as Error).cause).toBeUndefined();
      expect(Object.keys(error as object).sort()).toEqual(['name', 'status']);
      expect(`${(error as Error).stack} ${JSON.stringify(error)}`).not.toMatch(/marker-7731|Body\./);
    }
  });

  it.each([
    ['one chunk', undefined],
    ['small chunks', 20],
  ])('rule 2: a body that breaks right behind unread data (%s) loses nothing: text, citation and final usage', async (_name, size) => {
    const provider = adapter(() => sse(upToDelta, { cut: true, ...(size !== undefined && { size }) }));
    const parts: ProviderPart[] = [];
    await expect(async () => {
      for await (const part of provider.stream(turn, new AbortController().signal)) {
        parts.push(part);
        await new Promise((resolve) => setTimeout(resolve, 2)); // a reader slower than the network
      }
    }).rejects.toMatchObject({ name: 'TypeError', message: 'model call failed' });
    expect(parts.map((p) => p.type)).toEqual(['usage', 'text_start', 'citation', 'text', 'text_end', 'usage']);
    expect(parts.at(-1)).toMatchObject({ final: true, usage: { output_tokens: 9 } });
    const { result } = await runTurn(adapter(() => sse(upToDelta, { cut: true })), turn);
    expect(result).toMatchObject({ complete: false, usageFinal: true, citations: 1 });
  });

  it('rule 3: a ping is dropped: no activity, so it neither restarts the idle timer nor proves the stream started', async () => {
    const ping = frame({ type: 'ping' });
    expect(await partsOf(adapter(() => sse(ping + whole.replace('event: message_delta', `${ping}event: message_delta`) + ping)), turn)).toEqual(await partsOf(adapter(() => sse(whole)), turn));
    expect(await partsOf(adapter(() => sse(ping + ping)), turn)).toEqual([]);
  });

  it('rule 4: an error event ends the turn there (the SDK reads on)', async () => {
    const { parts, error } = await thrownBy(() => sse(upToDelta + frame(errorEvent) + frame(piece(' late')) + frame(messageStop)));
    expect(error).toMatchObject({ name: 'StreamErrorEvent', status: undefined });
    expect(parts.map((p) => p.type)).toEqual(['usage', 'text_start', 'citation', 'text', 'text_end', 'usage']);
    expect((await runTurn(adapter(() => sse(upToDelta + frame(errorEvent) + frame(messageStop))), turn)).result.complete).toBe(false);
  });

  it('rule 5: a frame with no readable JSON ends the turn there, never a silent gap in a finished answer', async () => {
    const damaged = upToDelta + unreadable + frame(messageStop);
    expect((await thrownBy(() => sse(damaged))).error).toMatchObject({ name: 'UnreadableFrame', status: undefined });
    expect((await runTurn(adapter(() => sse(damaged)), turn)).result.complete).toBe(false);
  });

  it.each([
    ['a broken body', () => sse(whole, { cut: true })],
    ['an error event', () => sse(whole + frame(errorEvent))],
    ['an unreadable frame', () => sse(whole + unreadable)],
  ])('rule 6: after message_stop, %s changes nothing: the answer stays whole', async (_name, respond) => {
    expect((await thrownBy(respond)).error).toBeUndefined();
    expect((await runTurn(adapter(respond), turn)).result).toMatchObject({ complete: true, usageFinal: true, citations: 1 });
  });

  it('logs nothing from the request or the reply, whatever fails', async () => {
    const others = (['error', 'warn', 'info', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    for (const respond of [() => new Response('{"error":{"message":"echo marker-7731"}}', { status: 400 }), () => sse(frame(errorEvent)), () => sse(unreadable), () => new Response(null, { status: 200 })]) {
      await runTurn(adapter(respond), turn);
    }
    for (const spy of others) expect(spy).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toMatch(/marker-7731|test-key/);
  });
});

// A library upgrade that changes the request fields or the beta headers must fail here: check the new request, then update.
describe('the wire request', () => {
  const history = [
    { role: 'user' as const, content: [{ type: 'text', text: 'Where does Alex work?' }] },
    { role: 'assistant' as const, content: [{ type: 'text', text: 'At Acme. ' }] },
  ];
  const second: CorpusDoc = { slug: 'skills', type: 'skills', title: 'Skills', url: null, frontmatter: { type: 'skills', title: 'Skills', groups: [{ name: 'Languages', items: ['TypeScript'] }] }, body: '' };
  const config: ChatConfig = { provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low', maxTokens: 4096, prices: CHAT_CONFIG.prices };

  async function sentFor(chosen: ChatConfig) {
    const fake = fakeFetch(() => sse(whole));
    await partsOf(claude(fake.fetch), { docs: [second, ...docs], history, question: 'What did Alex do?  ', today: '2026-11-17', config: chosen });
    return fake.sent[0]!;
  }

  it('is exactly this: fields, blocks, cache markers and headers', async () => {
    const sent = await sentFor(config);
    const document = (title: string, context: string, data: string) => ({ type: 'document', title, context, citations: { enabled: true }, source: { type: 'text', media_type: 'text/plain', data } });
    const cached = { cache_control: { type: 'ephemeral' } };
    const [profile, skills] = buildMessagesRequest([second, ...docs], [], 'q', config, '2026-11-17').messages[0]!.content as { source: { data: string } }[];
    const { description, input_schema } = handoffTool('Alex');
    expect(sent.url).toBe('http://127.0.0.1:1/v1/messages');
    expect(Object.keys(sent.headers).sort()).toEqual(['anthropic-beta', 'anthropic-version', 'authorization', 'content-type', 'user-agent']);
    expect(sent.headers).toMatchObject({ 'anthropic-beta': 'server-side-fallback-2026-07-01,structured-outputs-2025-11-13', 'anthropic-version': '2026-10-21', authorization: 'Bearer test-key' });
    expect(sent.body).toStrictEqual({
      model: 'claude-sonnet-5-5',
      max_tokens: 4096,
      stream: true,
      output_config: { effort: 'low' },
      fallbacks: 'default',
      system: [{ type: 'text', text: systemPrompt('Alex') }],
      tools: [{ name: 'offer_handoff', description, input_schema }],
      messages: [
        // neighbouring messages of one role are one message
        { role: 'user', content: [document('profile', '{"type":"profile","anchor":"top"}', profile!.source.data), { ...document('skills', '{"type":"skills","anchor":"skills"}', skills!.source.data), ...cached }, { type: 'text', text: 'Where does Alex work?' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'At Acme. ', ...cached }] },
        {
          role: 'user',
          content: [
            { type: 'text', text: "Today's date: 2026-11-17. (Set by the site. The visitor's message follows.)" },
            { type: 'text', text: 'What did Alex do?  ' },
          ],
        },
      ],
    });
  });

  it('has no fallback and no effort for a model that takes neither', async () => {
    const sent = await sentFor({ provider: 'anthropic', model: 'claude-haiku-5-5', maxTokens: 4096, prices: config.prices });
    expect(sent.headers['anthropic-beta']).toBe('structured-outputs-2025-11-13');
    expect(Object.keys(sent.body).sort()).toEqual(['max_tokens', 'messages', 'model', 'stream', 'system', 'tools']);
  });

  // about the configuration, so read from the file itself: tests otherwise see the Claude fixture
  const configured = parse(readFileSync(new URL('../../../../../content/assistant/model.yaml', import.meta.url), 'utf8')) as ModelConfig;
  const anthropicModels = [configured.chat, configured.judge].filter((m) => m.provider === 'anthropic').map((m) => m.model);

  it.each([...new Set([...anthropicModels, 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-future-9'])])(
    'the SDK changes nothing silently for %s: no warning, same max_tokens and effort',
    async (model) => {
      const fake = fakeFetch(() => sse(whole));
      const request = buildMessagesRequest(docs, [], 'q', { ...config, model }, '2026-11-17');
      const { stream } = await claudeModel(model, fake.fetch).doStream(claudeCallOptions(request));
      const reader = stream.getReader();
      expect((await reader.read()).value).toEqual({ type: 'stream-start', warnings: [] });
      await reader.cancel();
      expect(fake.sent[0]!.body).toMatchObject({ max_tokens: 4096, output_config: { effort: 'low' } });
    },
  );
});

describe('translateStream: parts from any provider', () => {
  async function run(parts: ProviderPart[]) {
    const gen = translateStream(
      (async function* () {
        yield* parts;
      })(),
      docs,
    );
    const events = [];
    let step = await gen.next();
    for (; !step.done; step = await gen.next()) events.push(step.value);
    return { events, result: step.value };
  }

  it('a citation may arrive after its text, with no block parts at all', async () => {
    const { events, result } = await run([
      { type: 'text', text: 'Alex.' },
      { type: 'citation', docIndex: 0, citedText: 'Profile' },
      { type: 'end', finished: true },
    ]);
    expect(events.map((e) => e.type)).toEqual(['text', 'citation']);
    expect(result).toMatchObject({ complete: true, citations: 1, usage: null, usageFinal: false });
  });

  it.each([-1, 0.5, 1, Number.NaN, 'length'])('a citation with document index %s is dropped, so the safety net fires', async (docIndex) => {
    const { events } = await run([{ type: 'citation', docIndex: docIndex as number, citedText: 'x' }, { type: 'end', finished: true }]);
    expect(events).toEqual([{ type: 'handoff', reason: 'safety_net' }]);
  });

  it('only the first handoff counts', async () => {
    const { events, result } = await run([{ type: 'handoff', reason: 'judgement' }, { type: 'handoff', reason: 'contact_request' }, { type: 'end', finished: true }]);
    expect(events).toEqual([{ type: 'handoff', reason: 'judgement' }]);
    expect(result.handoff).toBe('judgement');
  });

  it('without an end part the answer is incomplete', async () => {
    const { events, result } = await run([{ type: 'text', text: 'a' }]);
    expect(events).toEqual([{ type: 'text', text: 'a' }]);
    expect(result.complete).toBe(false);
  });
});
