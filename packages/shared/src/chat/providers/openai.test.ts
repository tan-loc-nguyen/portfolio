// The OpenAI adapter over hand-written Responses API streams (no recording yet: that is a paid call).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adapters, fakeFetch, fixture, frames, input, partsOf, runTurn, sse, textOf } from './testkit';

const answer = 'Alex works at Acme as a Senior Software Engineer. Alex led the Wishlists migration. Alex\'s email is alex@example.com.';
const provider = (respond: () => Response) => {
  const fake = fakeFetch(respond);
  return { fake, adapter: adapters.openai(fake.fetch) };
};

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

describe('openai adapter', () => {
  it('openai stream yields text, citations, usage', async () => {
    for (const size of [undefined, 1, 37]) {
      const { adapter } = provider(() => sse(fixture('openai-cited.sse'), size === undefined ? {} : { size }));
      const { events, result } = await runTurn(adapter, input('openai'));
      expect(textOf(events)).toBe(answer);
      // docIndex is into orderDocs: experience-acme, then profile; the unknown slug cites nothing
      expect(events.filter((e) => e.type === 'citation')).toEqual([
        { type: 'citation', n: 1, slug: 'experience-acme', anchor: 'experience-acme', citedText: 'Senior Software Engineer, Acme' },
        { type: 'citation', n: 1, slug: 'experience-acme', anchor: 'experience-acme', citedText: 'Senior Software Engineer, Acme' },
        { type: 'citation', n: 2, slug: 'profile', anchor: 'top', citedText: 'Profile' },
      ]);
      expect(events.filter((e) => e.type === 'handoff')).toEqual([{ type: 'handoff', reason: 'judgement' }]);
      // input_tokens includes the cached and written tokens: neither is counted twice
      expect(result.usage).toEqual({ input_tokens: 200, output_tokens: 60, cache_read_input_tokens: 1800, cache_creation_input_tokens: 100 });
      expect(result).toMatchObject({ complete: true, usageFinal: true, fallbackSeen: false, rejectedBeforeStream: false, citations: 2, handoff: 'judgement' });
      expect(result.costUsd).toBeCloseTo((200 * 2 + 60 * 10 + 1800 * 0.5 + 100 * 4) / 1e6, 12);
      expect(result.assistantContent).toEqual([{ type: 'text', text: answer }]);
    }
  });

  it('sends one request: the Responses API, not stored, with the plain-text documents, the marker rules and the hand-off tool', async () => {
    const { fake, adapter } = provider(() => sse(fixture('openai-cited.sse')));
    const history = [
      { role: 'user' as const, content: [{ type: 'text', text: 'earlier question' }] },
      { role: 'assistant' as const, content: [{ type: 'text', text: 'earlier answer' }] },
    ];
    await partsOf(adapter, input('openai', { history }));
    expect(fake.sent).toHaveLength(1);
    const { url, body } = fake.sent[0]!;
    expect(url).toBe('http://127.0.0.1:1/v1/responses');
    expect(body).toMatchObject({ model: 'gpt-test', stream: true, store: false, max_output_tokens: 4096 });
    expect(body.tools).toEqual([expect.objectContaining({ type: 'function', name: 'offer_handoff' })]);
    expect(body.tool_choice).toBeUndefined();
    const sent = JSON.stringify(body.input);
    for (const part of ['[[slug-of-the-document]]', '<document slug=\\"experience-acme\\" type=\\"experience\\">', 'Alex joined Acme in January 2023.', 'earlier answer', "Today's date: 2026-11-17.", 'visitor question marker-7731']) expect(sent).toContain(part);
    expect(sent).not.toContain('cache_control');
  });

  it('sends no OpenRouter routing field, and a 503 keeps its plain log label', async () => {
    const { fake, adapter } = provider(() => sse(fixture('openai-cited.sse')));
    await partsOf(adapter, input('openai'));
    expect(fake.sent[0]!.body.provider).toBeUndefined();
    expect(adapter.requestText(input('openai'))).not.toContain('max_price');
    const logged: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => void logged.push(line));
    await runTurn(provider(() => new Response('{}', { status: 503 })).adapter, input('openai'));
    expect(logged.join()).toContain('"kind":"http_503"');
  });

  it('requestText holds everything that is sent, and an unbuildable request throws before any call', () => {
    const { fake, adapter } = provider(() => sse(''));
    const text = adapter.requestText(input('openai'));
    for (const part of ['offer_handoff', 'Corpus body about Alex.', 'slug-of-the-document', 'marker-7731']) expect(text).toContain(part);
    expect(() => adapter.stream(input('openai', { today: '2026-02-30' }), new AbortController().signal)).toThrow(/today/);
    adapter.stream(input('openai'), new AbortController().signal); // not read: nothing is called
    expect(fake.sent).toHaveLength(0);
  });

  it('an answer with no valid marker gets the safety-net card', async () => {
    // 'erience-acme]' also matches the markers the fixture splits across deltas
    const stream = fixture('openai-cited.sse').replaceAll('erience-acme]', 'erience-nope]').replaceAll('[[profile]', '[[nobody]').replaceAll('offer_handoff', 'other_tool');
    const { events, result } = await runTurn(provider(() => sse(stream)).adapter, input('openai'));
    expect(events.filter((e) => e.type === 'citation')).toEqual([]);
    expect(events.at(-1)).toEqual({ type: 'handoff', reason: 'safety_net' });
    expect(result).toMatchObject({ complete: true, citations: 0 });
  });

  const completed = (over: Record<string, unknown> = {}) => ({ type: 'response.completed', sequence_number: 9, response: { id: 'resp_1', usage: { input_tokens: 100, output_tokens: 5 }, ...over } });
  const created = { type: 'response.created', sequence_number: 0, response: { id: 'resp_1', created_at: 1, model: 'gpt-test' } };
  const item = { type: 'response.output_item.added', sequence_number: 2, output_index: 0, item: { id: 'msg_1', type: 'message' } };
  const delta = (text: string) => ({ type: 'response.output_text.delta', sequence_number: 3, item_id: 'msg_1', output_index: 0, delta: text });

  const secondItem = { type: 'response.output_item.added', sequence_number: 5, output_index: 1, item: { id: 'msg_2', type: 'message' } };
  const done = (id: string, index: number) => ({ type: 'response.output_item.done', sequence_number: 4, output_index: index, item: { id, type: 'message' } });
  const second = (text: string) => ({ type: 'response.output_text.delta', sequence_number: 6, item_id: 'msg_2', output_index: 1, delta: text });
  const twoItems = (a: string, b: string) => frames(created, item, delta(a), done('msg_1', 0), secondItem, second(b), done('msg_2', 1), completed());

  it('a marker split across two message items stays hidden and cites the sentence before it', async () => {
    const whole = 'Alex works at Acme.[[experience-acme]] Next.';
    for (let i = 1; i < whole.length; i++) {
      const parts = await partsOf(provider(() => sse(twoItems(whole.slice(0, i), whole.slice(i)))).adapter, input('openai'));
      expect(textOf(parts), `split at ${i}`).toBe('Alex works at Acme. Next.');
      const spans: { text: string; citations: number }[] = [];
      for (const part of parts) {
        if (part.type === 'text_start') spans.push({ text: '', citations: 0 });
        else if (part.type === 'text') spans.at(-1)!.text += part.text;
        else if (part.type === 'citation') spans.at(-1)!.citations++;
      }
      // one citation, on the span that ends with the sentence the marker follows (an item break may start that span mid-sentence)
      const cited = spans.filter((s) => s.citations > 0);
      expect(cited.map((s) => s.citations), `split at ${i}`).toEqual([1]);
      expect(cited[0]!.text.trimEnd(), `split at ${i}`).toMatch(/\.$/);
      expect(cited[0]!.text, `split at ${i}`).not.toContain('Next');
      expect('Alex works at Acme.', `split at ${i}`).toContain(cited[0]!.text.trim());
    }
  });

  it('a full stop that arrives in the next item stays with its sentence: the marker never moves to the next one', async () => {
    const parts = await partsOf(provider(() => sse(twoItems('Alex works at Acme', '.[[experience-acme]] Uncited next.'))).adapter, input('openai'));
    expect(parts.filter((p) => ['text', 'citation', 'text_end'].includes(p.type)).map((p) => (p.type === 'text' ? p.text : p.type))).toEqual([
      'Alex works at Acme',
      '.',
      'citation',
      ' ',
      'text_end',
      'Uncited next.',
      'text_end',
    ]);
  });

  it('a new message item starts a new span, so its marker does not cite the item before', async () => {
    const parts = await partsOf(provider(() => sse(twoItems('Uncited claim', 'Cited claim.[[profile]]'))).adapter, input('openai'));
    expect(parts.filter((p) => ['text_start', 'text', 'citation', 'text_end'].includes(p.type)).map((p) => (p.type === 'text' ? p.text : p.type))).toEqual([
      'text_start',
      'Uncited claim',
      'text_end',
      'text_start',
      'Cited claim.',
      'citation',
      'text_end',
    ]);
  });

  it('an answer that only markers make up is not a cited answer', async () => {
    const { events, result } = await runTurn(provider(() => sse(frames(created, item, delta('[[profile]][[experience-acme]]'), completed()))).adapter, input('openai'));
    expect(events).toEqual([{ type: 'handoff', reason: 'safety_net' }]);
    expect(result.assistantContent).toEqual([]);
  });

  it('an incomplete response (max_output_tokens) keeps its billed usage but is not a finished answer', async () => {
    const stream = frames(created, item, delta('Alex.'), { type: 'response.incomplete', sequence_number: 9, response: { incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 100, output_tokens: 4096 } } });
    const { result } = await runTurn(provider(() => sse(stream)).adapter, input('openai'));
    expect(result).toMatchObject({ complete: false, usageFinal: true, usage: { input_tokens: 100, output_tokens: 4096 } });
  });

  it.each([
    ['no usage', { usage: null }],
    ['no input tokens', { usage: { input_tokens: 0, output_tokens: 5 } }],
    ['more cached tokens than input', { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 8, cache_write_tokens: 3 } } }],
    ['a negative count', { usage: { input_tokens: 100, output_tokens: -5 } }],
  ])('usage that cannot be trusted (%s) is not a known cost: the reservation settles', async (_name, over) => {
    const { result } = await runTurn(provider(() => sse(frames(created, item, delta('Alex.'), completed(over)))).adapter, input('openai'));
    expect(result.usageFinal).toBe(false);
  });

  it.each([
    ['a clean close', false],
    ['a cut connection', true],
  ])('%s before the terminal event is incomplete with unknown usage', async (_name, cut) => {
    const { result } = await runTurn(provider(() => sse(frames(created, item, delta('Alex.')), { cut })).adapter, input('openai'));
    expect(result).toMatchObject({ complete: false, usageFinal: false, usage: null, rejectedBeforeStream: false });
  });

  it('a refusal text is not a finished answer', async () => {
    const stream = frames(created, item, { type: 'response.refusal.delta', sequence_number: 3, item_id: 'msg_1', output_index: 0, delta: 'No.' }, completed());
    expect((await runTurn(provider(() => sse(stream)).adapter, input('openai'))).result).toMatchObject({ complete: false, usageFinal: true });
  });
});
