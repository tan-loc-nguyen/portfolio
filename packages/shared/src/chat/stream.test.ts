import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { parseMarkdownDoc } from '../corpus/parse';
import type { CorpusDoc } from '../corpus/schema';
import { orderDocs } from './prompt';
import { anthropicParts, readCitation } from './providers/anthropic';
import { translateStream } from './stream';
import { ChatEventSchema } from './types';
import type { ChatEvent } from './types';

type Raw = Anthropic.Beta.Messages.BetaRawMessageStreamEvent;
type Result = Awaited<ReturnType<typeof run>>['result'];

const FIXTURES = join(import.meta.dirname, '../../../../data/example/corpus');
const docs: CorpusDoc[] = readdirSync(FIXTURES)
  .filter((f) => f.endsWith('.md'))
  .map((f) => parseMarkdownDoc(f, readFileSync(join(FIXTURES, f), 'utf8')));
// document_index order = orderDocs(docs): 0 experience-acme, 1 experience-globex, 2 how-i-work, 3 profile, 4 project-wishlists, 5 skills.

// Raw API events reach the translator through the Claude adapter, as in a turn.
const translate = (events: AsyncIterable<Raw>, d: CorpusDoc[]) => translateStream(anthropicParts(events), d);

// The JSON boundary: recorded/hand-written events are plain objects, cast once here.
const asRaw = (e: unknown): Raw => e as Raw;
const recorded = (name: string): Raw[] =>
  (JSON.parse(readFileSync(join(import.meta.dirname, '__fixtures__', `${name}.json`), 'utf8')) as unknown[]).map(asRaw);

async function* from(events: unknown[], opts: { throwAfter?: Error } = {}): AsyncGenerator<Raw> {
  for (const e of events) yield asRaw(e);
  if (opts.throwAfter) throw opts.throwAfter;
}

async function run(events: unknown[], d: CorpusDoc[] = docs, opts: { throwAfter?: Error } = {}) {
  const out: ChatEvent[] = [];
  const gen = translate(from(events, opts), d);
  let step = await gen.next();
  while (!step.done) {
    out.push(step.value);
    step = await gen.next();
  }
  for (const e of out) expect(ChatEventSchema.safeParse(e).success, JSON.stringify(e)).toBe(true);
  return { events: out, result: step.value };
}

// --- synthetic event builders (shapes verified live in Task 4.1) ---
const usage0 = {
  input_tokens: 10,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 500,
  cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
  output_tokens: 3,
};
const start = (usage: Record<string, unknown> = usage0) => ({ type: 'message_start', message: { type: 'message', role: 'assistant', content: [], usage } });
const stop = (reason: string | null = 'end_turn', usage: Record<string, unknown> = { output_tokens: 40 }) => [
  { type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null }, usage },
  { type: 'message_stop' },
];
const textStart = (index: number, cited = false) => ({
  type: 'content_block_start',
  index,
  content_block: cited ? { citations: [], type: 'text', text: '' } : { type: 'text', text: '' },
});
const textDelta = (index: number, text: string) => ({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
const cite = (index: number, document_index: unknown, cited_text: unknown) => ({
  type: 'content_block_delta',
  index,
  delta: {
    type: 'citations_delta',
    citation: { type: 'char_location', cited_text, document_index, document_title: 'x', start_char_index: 0, end_char_index: 5 },
  },
});
const blockStop = (index: number) => ({ type: 'content_block_stop', index });
const text = (index: number, ...parts: string[]) => [textStart(index), ...parts.map((p) => textDelta(index, p)), blockStop(index)];
const citedText = (index: number, document_index: unknown, cited_text: unknown, body: string) => [
  textStart(index, true),
  cite(index, document_index, cited_text),
  textDelta(index, body),
  blockStop(index),
];
const toolStart = (index: number, name = 'offer_handoff') => ({
  type: 'content_block_start',
  index,
  content_block: { type: 'tool_use', id: 'toolu_x', name, input: {}, caller: { type: 'direct' } },
});
const jsonDelta = (index: number, partial_json: string) => ({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json } });
const tool = (index: number, json: string[], name = 'offer_handoff') => [toolStart(index, name), jsonDelta(index, ''), ...json.map((j) => jsonDelta(index, j)), blockStop(index)];
const handoffTool = (index: number, reason: string) => tool(index, ['{"reaso', `n": "${reason}"}`]);
const textOf = (events: ChatEvent[]) => events.map((e) => (e.type === 'text' ? e.text : '')).join('');
const types = (events: ChatEvent[]) => events.map((e) => e.type);

describe('recorded streams (Haiku 5.5, fixture corpus)', () => {
  it('cited answer: text plus numbered citations with the right slug and anchor, no handoff', async () => {
    const { events, result } = await run(recorded('cited-answer'));
    expect(textOf(events)).toMatch(/^Alex worked as a Senior Software Engineer at Acme\./);
    const citations = events.filter((e) => e.type === 'citation');
    expect(citations.map((c) => c.n)).toEqual([1, 2, 3, 4]);
    expect(citations.every((c) => c.slug === 'experience-acme' && c.anchor === 'experience-acme')).toBe(true);
    expect(citations[0]).toEqual({
      type: 'citation',
      n: 1,
      slug: 'experience-acme',
      anchor: 'experience-acme',
      citedText: 'Worked as Senior Software Engineer at Acme.\n',
    });
    expect(events.some((e) => e.type === 'handoff')).toBe(false);
    expect(result.complete).toBe(true);
    expect(result.citations).toBe(4);
    expect(result.handoff).toBeNull();
    expect(result.usage).toEqual({ input_tokens: 47, output_tokens: 221, cache_read_input_tokens: 0, cache_creation_input_tokens: 6072 });
    expect(result.assistantContent).toEqual([{ type: 'text', text: textOf(events) }]);
  });

  it('handoff answer: one not_in_corpus handoff after the text, no safety net, thinking ignored', async () => {
    const { events, result } = await run(recorded('handoff'));
    expect(textOf(events)).toMatch(/^I don't have that in Tan's notes\./);
    const handoffs = events.filter((e) => e.type === 'handoff');
    expect(handoffs).toEqual([{ type: 'handoff', reason: 'not_in_corpus' }]);
    expect(events.at(-1)).toEqual({ type: 'handoff', reason: 'not_in_corpus' });
    const cite1 = events.find((e) => e.type === 'citation');
    expect(cite1).toMatchObject({ n: 1, slug: 'profile', anchor: 'top' });
    expect(result).toMatchObject({ complete: true, handoff: 'not_in_corpus', citations: 1 });
    expect(result.usage).toMatchObject({ input_tokens: 47, output_tokens: 405, cache_read_input_tokens: 6072 });
  });
});

describe('text and citations', () => {
  it('turns text deltas into text events and ignores empty ones; identical consecutive deltas are real text', async () => {
    const { events } = await run([start(), ...text(0, 'ha', '', 'ha', ' ', ''), ...citedText(1, 0, 'c', 'x'), ...stop()]);
    expect(events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text)).toEqual(['ha', 'ha', ' ', 'x']);
  });

  it('numbers citations from 1 in order of first appearance; the same doc and span reuses its number', async () => {
    const { events, result } = await run([
      start(),
      ...citedText(0, 3, 'span A', 'a'),
      ...citedText(1, 0, 'span B', 'b'),
      ...citedText(2, 3, 'span A', 'c'),
      ...citedText(3, 4, 'span A', 'd'), // same text, other doc: new number
      ...citedText(4, 3, 'span C', 'e'), // same doc, other span: new number
      ...stop(),
    ]);
    expect(events.filter((e) => e.type === 'citation').map((e) => (e as { n: number }).n)).toEqual([1, 2, 1, 3, 4]);
    expect(result.citations).toBe(4);
  });

  it('maps document_index through orderDocs(docs), whatever order the caller holds the docs in', async () => {
    const shuffled = [...orderDocs(docs)].reverse();
    const { events } = await run(
      [start(), ...citedText(0, 4, 'w', 'a'), ...citedText(1, 2, 'h', 'b'), ...citedText(2, 5, 's', 'c'), ...citedText(3, 3, 'p', 'd'), ...stop()],
      shuffled,
    );
    expect(events.filter((e) => e.type === 'citation').map((e) => [(e as { slug: string }).slug, (e as { anchor: string | null }).anchor])).toEqual([
      ['project-wishlists', 'project-wishlists'],
      ['how-i-work', null],
      ['skills', 'skills'],
      ['profile', 'top'],
    ]);
  });

  it('emits a citation when its delta arrives, before or between the text deltas of its block', async () => {
    const { events } = await run([
      start(),
      textStart(0, true),
      textDelta(0, 'first '),
      cite(0, 0, 'late'),
      textDelta(0, 'second'),
      blockStop(0),
      ...citedText(1, 0, 'early', 'third'),
      ...stop(),
    ]);
    expect(types(events)).toEqual(['text', 'citation', 'text', 'citation', 'text']);
  });

  it('ignores a citation whose document_index is out of range or not an integer, or whose text is missing; no crash', async () => {
    const { events, result } = await run([
      start(),
      ...citedText(0, 6, 'x', 'a'),
      ...citedText(1, -1, 'x', 'b'),
      ...citedText(2, 1.5, 'x', 'c'),
      ...citedText(3, '0', 'x', 'd'),
      ...citedText(4, 0, undefined, 'e'),
      ...citedText(5, 0, 42, 'f'),
      ...stop(),
    ]);
    expect(events.filter((e) => e.type === 'citation')).toEqual([]);
    expect(textOf(events)).toBe('abcdef');
    expect(result.citations).toBe(0);
    // no valid citation and no handoff: the safety net applies
    expect(events.at(-1)).toEqual({ type: 'handoff', reason: 'safety_net' });
  });

  it('a doc list that is too short makes every index out of range (ignored)', async () => {
    const { events } = await run([start(), ...citedText(0, 0, 'x', 'a'), ...stop()], []);
    expect(events.filter((e) => e.type === 'citation')).toEqual([]);
  });

  it('keeps no citation anchor for a doc type without one', async () => {
    const { events } = await run([start(), ...citedText(0, 2, 'x', 'a'), ...stop()]);
    expect(events.find((e) => e.type === 'citation')).toMatchObject({ slug: 'how-i-work', anchor: null });
  });
});

describe('handoff tool call', () => {
  it.each(['not_in_corpus', 'judgement', 'contact_request'] as const)('%s: one handoff event, returned in the result', async (reason) => {
    const { events, result } = await run([start(), ...text(0, 'ok'), ...handoffTool(1, reason), ...stop('tool_use')]);
    expect(events.filter((e) => e.type === 'handoff')).toEqual([{ type: 'handoff', reason }]);
    expect(result.handoff).toBe(reason);
    expect(result.complete).toBe(true);
  });

  it('emits the handoff when the tool block stops (not before), exactly once', async () => {
    const source = [start(), ...text(0, 'ok'), ...handoffTool(1, 'judgement'), ...stop('tool_use')];
    let pulled = 0;
    async function* spy(): AsyncGenerator<Raw> {
      for (const e of source) {
        pulled += 1;
        yield asRaw(e);
      }
    }
    const handoffsAt: number[] = [];
    const gen = translate(spy(), docs);
    for (let s = await gen.next(); !s.done; s = await gen.next()) if (s.value.type === 'handoff') handoffsAt.push(pulled);
    expect(handoffsAt).toHaveLength(1);
    expect(source[handoffsAt[0]! - 1]).toEqual(blockStop(1));
  });

  it.each([
    ['unknown reason', ['{"reason": "because"}']],
    ['missing reason', ['{"other": 1}']],
    ['reason of the wrong type', ['{"reason": 3}']],
    ['safety_net is not a model reason', ['{"reason": "safety_net"}']],
    ['not an object', ['"judgement"']],
    ['array', ['["judgement"]']],
    ['truncated JSON', ['{"reason": "judge']],
    ['empty input', []],
    ['invalid JSON', ['{reason: judgement}']],
  ])('ignores the tool call: %s (no handoff, no crash; the safety net applies with no citations)', async (_name, json) => {
    const { events, result } = await run([start(), ...text(0, 'ok'), ...tool(1, json), ...stop('tool_use')]);
    expect(events.filter((e) => e.type === 'handoff')).toEqual([{ type: 'handoff', reason: 'safety_net' }]);
    expect(result.handoff).toBeNull();
    expect(result.complete).toBe(true);
  });

  it('an ignored tool call does not trigger the safety net when the answer is cited', async () => {
    const { events } = await run([start(), ...citedText(0, 0, 'x', 'a'), ...tool(1, ['{"reason":"nope"}']), ...stop('tool_use')]);
    expect(events.some((e) => e.type === 'handoff')).toBe(false);
  });

  it('a tool block that never stops (stream cut inside the JSON) is ignored', async () => {
    const { events, result } = await run([start(), ...text(0, 'ok'), toolStart(1), jsonDelta(1, '{"reason": "judgement"}'), ...stop('tool_use')]);
    expect(events.filter((e) => e.type === 'handoff')).toEqual([{ type: 'handoff', reason: 'safety_net' }]);
    expect(result.handoff).toBeNull();
  });

  it('with several tool calls, only the first valid one produces a handoff', async () => {
    const { events, result } = await run([
      start(),
      ...text(0, 'ok'),
      ...tool(1, ['{"reason":"nope"}']),
      ...handoffTool(2, 'judgement'),
      ...handoffTool(3, 'contact_request'),
      ...stop('tool_use'),
    ]);
    expect(events.filter((e) => e.type === 'handoff')).toEqual([{ type: 'handoff', reason: 'judgement' }]);
    expect(result.handoff).toBe('judgement');
  });

  it('ignores tool calls with another name', async () => {
    const { events } = await run([start(), ...text(0, 'ok'), ...tool(1, ['{"reason":"judgement"}'], 'something_else'), ...stop('tool_use')]);
    expect(events.filter((e) => e.type === 'handoff')).toEqual([{ type: 'handoff', reason: 'safety_net' }]);
  });

  it('caps the tool input it will buffer: an oversized input is ignored and later blocks still work', async () => {
    const huge = `{"reason": "judgement", "pad": "${'x'.repeat(5000)}"}`;
    const { events, result } = await run([
      start(),
      ...text(0, 'ok'),
      ...tool(1, [huge.slice(0, 2500), huge.slice(2500)]),
      ...handoffTool(2, 'contact_request'),
      ...stop('tool_use'),
    ]);
    expect(events.filter((e) => e.type === 'handoff')).toEqual([{ type: 'handoff', reason: 'contact_request' }]);
    expect(result.handoff).toBe('contact_request');
  });
});

describe('safety net', () => {
  it('a text-only answer gets handoff: safety_net after the text; the result handoff stays null', async () => {
    const { events, result } = await run([start(), ...text(0, 'Hello! Ask me about Alex.'), ...stop()]);
    expect(types(events)).toEqual(['text', 'handoff']);
    expect(events[1]).toEqual({ type: 'handoff', reason: 'safety_net' });
    expect(result).toMatchObject({ complete: true, handoff: null, citations: 0 });
  });

  it('an answer with no text at all (only thinking) also gets the safety net', async () => {
    const { events } = await run([
      start(),
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG' } },
      blockStop(0),
      ...stop(),
    ]);
    expect(events).toEqual([{ type: 'handoff', reason: 'safety_net' }]);
  });

  it('is not added when there is a citation', async () => {
    const { events } = await run([start(), ...citedText(0, 0, 'x', 'a'), ...stop()]);
    expect(events.some((e) => e.type === 'handoff')).toBe(false);
  });

  it('is not added to an incomplete answer (the caller shows the unavailable notice and card instead)', async () => {
    for (const reason of ['refusal', 'max_tokens']) {
      const { events } = await run([start(), ...text(0, 'partial'), ...stop(reason)]);
      expect(events.some((e) => e.type === 'handoff')).toBe(false);
    }
  });
});

describe('incomplete answers', () => {
  it('refusal: text so far is emitted, complete is false, no handoff, usage kept', async () => {
    const { events, result } = await run([start(), ...text(0, 'I cannot'), ...stop('refusal', { output_tokens: 9 })]);
    expect(textOf(events)).toBe('I cannot');
    expect(result.complete).toBe(false);
    expect(result.handoff).toBeNull();
    expect(result.usage).toEqual({ input_tokens: 10, output_tokens: 9, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 });
  });

  it('max_tokens is an incomplete answer', async () => {
    const { result } = await run([start(), ...text(0, 'cut off mid'), ...stop('max_tokens')]);
    expect(result.complete).toBe(false);
  });

  it('a refusal after a valid handoff is still incomplete, and the handoff already emitted stays', async () => {
    const { events, result } = await run([start(), ...text(0, 'a'), ...handoffTool(1, 'judgement'), ...stop('refusal')]);
    expect(events.filter((e) => e.type === 'handoff')).toHaveLength(1);
    expect(result.complete).toBe(false);
  });

  it.each(['pause_turn', 'model_context_window_exceeded', 'compaction', 'something_new', null])('stop_reason %s is not a finished answer', async (reason) => {
    const { result } = await run([start(), ...text(0, 'a'), ...stop(reason as string | null)]);
    expect(result.complete).toBe(false);
  });

  it.each(['end_turn', 'tool_use', 'stop_sequence'])('stop_reason %s is a finished answer', async (reason) => {
    const { result } = await run([start(), ...citedText(0, 0, 'x', 'a'), ...stop(reason)]);
    expect(result.complete).toBe(true);
  });

  it('a stream that ends without message_stop (connection cut) is incomplete', async () => {
    const { events, result } = await run([start(), ...citedText(0, 0, 'x', 'a'), stop()[0]]);
    expect(textOf(events)).toBe('a');
    expect(result.complete).toBe(false);
  });

  it('a stream that ends right after message_start is incomplete and emits nothing', async () => {
    const { events, result } = await run([start()]);
    expect(events).toEqual([]);
    expect(result).toMatchObject({ complete: false, handoff: null, citations: 0, assistantContent: [] });
  });

  it('an in-stream error event makes it incomplete', async () => {
    const { events, result } = await run([start(), ...text(0, 'half'), { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, ...stop()]);
    expect(textOf(events)).toBe('half');
    expect(result.complete).toBe(false);
  });

  it('an iterator that throws midway: text so far, complete false, nothing thrown; usage is the message_start placeholder only (usageFinal false)', async () => {
    const { events, result } = await run([start(), ...text(0, 'so', ' far')], docs, { throwAfter: new Error('socket hang up') });
    expect(textOf(events)).toBe('so far');
    expect(events.some((e) => e.type === 'handoff')).toBe(false);
    expect(result.complete).toBe(false);
    // output_tokens 3 is message_start's placeholder, not what the model produced: it must not be mistaken for the real count.
    expect(result.usage).toEqual({ input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 });
    expect(result.usageFinal).toBe(false);
    expect(result.assistantContent).toEqual([{ type: 'text', text: 'so far' }]);
  });

  it('an iterator that throws before any event: no events, usage null, complete false', async () => {
    const { events, result } = await run([], docs, { throwAfter: new Error('connect failed') });
    expect(events).toEqual([]);
    expect(result).toEqual({ usage: null, usageFinal: false, fallbackSeen: false, assistantContent: [], handoff: null, citations: 0, complete: false });
  });

  it('keeps citations already counted when the stream throws', async () => {
    const { result } = await run([start(), ...citedText(0, 0, 'x', 'a')], docs, { throwAfter: new Error('x') });
    expect(result).toMatchObject({ citations: 1, complete: false });
  });

  it('a non-Error throw (string, undefined) is handled the same way', async () => {
    async function* thrower(): AsyncGenerator<Raw> {
      yield asRaw(start());
      throw 'boom';
    }
    const gen = translate(thrower(), docs);
    let s = await gen.next();
    while (!s.done) s = await gen.next();
    expect(s.value.complete).toBe(false);
  });
});

describe('blocks to ignore', () => {
  it('ignores thinking, redacted thinking, empty text blocks and fallback blocks', async () => {
    const { events, result } = await run([
      start(),
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'secret reasoning' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG' } },
      blockStop(0),
      { type: 'content_block_start', index: 1, content_block: { type: 'redacted_thinking', data: 'zzz' } },
      blockStop(1),
      textStart(2),
      blockStop(2),
      { type: 'content_block_start', index: 3, content_block: { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-sonnet-5-5' }, trigger: { type: 'refusal', category: null } } },
      blockStop(3),
      ...citedText(4, 0, 'x', 'The answer.'),
      ...stop(),
    ]);
    expect(textOf(events)).toBe('The answer.');
    expect(result.assistantContent).toEqual([{ type: 'text', text: 'The answer.' }]);
    expect(result.complete).toBe(true);
  });

  it('a thinking_delta or text on a block that is not a text block is not emitted', async () => {
    const { events } = await run([
      start(),
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
      textDelta(0, 'leaked?'),
      blockStop(0),
      ...citedText(1, 0, 'x', 'ok'),
      ...stop(),
    ]);
    expect(textOf(events)).toBe('ok');
  });
});

describe('usage', () => {
  it('takes the input and cache fields from message_start and lets the cumulative message_delta override them', async () => {
    const { result } = await run([
      start({ input_tokens: 15, cache_creation_input_tokens: 6046, cache_read_input_tokens: 0, output_tokens: 2 }),
      ...citedText(0, 0, 'x', 'a'),
      ...stop('end_turn', { input_tokens: 16, cache_creation_input_tokens: 6046, cache_read_input_tokens: 100, output_tokens: 300, output_tokens_details: { thinking_tokens: 120 } }),
    ]);
    expect(result.usage).toEqual({ input_tokens: 16, output_tokens: 300, cache_read_input_tokens: 100, cache_creation_input_tokens: 6046 });
  });

  it('null fields in message_delta keep the value from message_start', async () => {
    const { result } = await run([
      start({ input_tokens: 15, cache_creation_input_tokens: 7, cache_read_input_tokens: 9, output_tokens: 2 }),
      ...citedText(0, 0, 'x', 'a'),
      ...stop('end_turn', { input_tokens: null, cache_creation_input_tokens: null, cache_read_input_tokens: null, output_tokens: 50 }),
    ]);
    expect(result.usage).toEqual({ input_tokens: 15, output_tokens: 50, cache_read_input_tokens: 9, cache_creation_input_tokens: 7 });
  });

  it('is null when no usage was seen, and omits cache fields the API did not report', async () => {
    const none = await run([...citedText(0, 0, 'x', 'a'), { type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { type: 'message_stop' }]);
    expect(none.result.usage).toBeNull();
    const some = await run([start({ input_tokens: 4, output_tokens: 1 }), ...citedText(0, 0, 'x', 'a'), ...stop()]);
    expect(some.result.usage).toEqual({ input_tokens: 4, output_tokens: 40 });
  });
});

describe('assistantContent', () => {
  it('is one plain text block with the whole answer joined, without citations or tool_use', async () => {
    const { result } = await run([start(), ...text(0, 'One. '), ...citedText(1, 0, 'x', 'Two. '), ...text(2, 'Three.'), ...handoffTool(3, 'judgement'), ...stop('tool_use')]);
    expect(result.assistantContent).toEqual([{ type: 'text', text: 'One. Two. Three.' }]);
  });

  it('is empty when no text was produced (handoff-only answers store nothing)', async () => {
    const { result } = await run([start(), ...handoffTool(0, 'contact_request'), ...stop('tool_use')]);
    expect(result.assistantContent).toEqual([]);
    const blank = await run([start(), ...text(0, '  \n'), ...handoffTool(1, 'judgement'), ...stop('tool_use')]);
    expect(blank.result.assistantContent).toEqual([]);
  });
});

describe('streaming safety', () => {
  const junk: unknown[] = [
    null,
    undefined,
    42,
    'text',
    [],
    {},
    { type: 'ping' },
    { type: 'brand_new_event', index: 0 },
    { type: 'content_block_delta' },
    { type: 'content_block_delta', index: 0 },
    { type: 'content_block_delta', index: 'zero', delta: { type: 'text_delta', text: 'x' } },
    { type: 'content_block_delta', index: 99, delta: null },
    { type: 'content_block_delta', index: 99, delta: { type: 'text_delta', text: 123 } },
    { type: 'content_block_delta', index: 99, delta: { type: 'citations_delta' } },
    { type: 'content_block_delta', index: 99, delta: { type: 'citations_delta', citation: null } },
    { type: 'content_block_delta', index: 99, delta: { type: 'input_json_delta', partial_json: 5 } },
    { type: 'content_block_start' },
    { type: 'content_block_start', index: 7, content_block: null },
    { type: 'content_block_stop' },
    { type: 'content_block_stop', index: 12 },
    { type: 'message_start' },
    { type: 'message_start', message: null },
    { type: 'message_delta' },
    { type: 'message_delta', delta: null, usage: 'lots' },
    { type: 'message_delta', delta: {}, usage: { input_tokens: 'many', output_tokens: -4 } },
  ];

  it('never throws for malformed or unknown events and still translates the valid ones around them', async () => {
    const { events, result } = await run([...junk, start(), ...junk, ...citedText(0, 0, 'x', 'ok'), ...junk, ...stop(), { type: 'garbage' }]);
    expect(textOf(events)).toBe('ok');
    expect(result.citations).toBe(1);
    expect(result.complete).toBe(true);
    expect(result.usage).toEqual({ input_tokens: 10, output_tokens: 40, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 });
  });

  it('ignores any delta for a block that never started or was already stopped (a late delta cannot leak text or citations)', async () => {
    const { events, result } = await run([
      start(),
      textDelta(0, 'orphan'),
      cite(0, 0, 'orphan span'),
      jsonDelta(0, '{"reason":"judgement"}'),
      { type: 'content_block_start', index: 1, content_block: { type: 'thinking', thinking: '', signature: '' } },
      blockStop(1),
      textDelta(1, 'late thinking text'),
      ...citedText(2, 0, 'x', 'ok'),
      textDelta(2, ' after stop'),
      cite(2, 0, 'after stop span'),
      ...stop(),
    ]);
    expect(textOf(events)).toBe('ok');
    expect(result.citations).toBe(1);
    expect(result.handoff).toBeNull();
  });

  it('stops reading the source and calls its return() when the consumer stops iterating', async () => {
    let returned = 0;
    let pulled = 0;
    const source: AsyncIterable<Raw> = {
      [Symbol.asyncIterator]() {
        return {
          next: () => {
            pulled += 1;
            const value = pulled === 1 ? start() : pulled === 2 ? textStart(0) : textDelta(0, `t${pulled}`);
            return Promise.resolve({ done: false, value: asRaw(value) });
          },
          return: () => {
            returned += 1;
            return Promise.resolve({ done: true, value: undefined });
          },
        };
      },
    };
    const gen = translate(source, docs);
    const first = await gen.next();
    expect(first.value).toEqual({ type: 'text', text: 't3' });
    const ended = await gen.return({ usage: null, usageFinal: false, fallbackSeen: false, assistantContent: [], handoff: null, citations: 0, complete: false });
    expect(ended.done).toBe(true);
    expect(returned).toBe(1);
    expect(pulled).toBe(3);
  });

  it('also works through for-await with break', async () => {
    let returned = 0;
    async function* source(): AsyncGenerator<Raw> {
      try {
        yield asRaw(start());
        yield asRaw(textStart(0));
        for (let i = 0; ; i++) yield asRaw(textDelta(0, 'x'));
      } finally {
        returned += 1;
      }
    }
    for await (const e of translate(source(), docs)) {
      if (e.type === 'text') break;
    }
    expect(returned).toBe(1);
  });

  it('does not call return() when the source finished on its own; a failing return() is swallowed', async () => {
    let returned = 0;
    const events = [start(), ...citedText(0, 0, 'x', 'a'), ...stop()];
    const source: AsyncIterable<Raw> = {
      [Symbol.asyncIterator]() {
        let i = 0;
        return {
          next: () => Promise.resolve(i < events.length ? { done: false as const, value: asRaw(events[i++]) } : { done: true as const, value: undefined }),
          return: () => {
            returned += 1;
            return Promise.reject(new Error('abort failed'));
          },
        };
      },
    };
    const gen = translate(source, docs);
    for (let s = await gen.next(); !s.done; s = await gen.next());
    expect(returned).toBe(0);

    const gen2 = translate(source, docs);
    await gen2.next();
    await expect(gen2.return({ usage: null, usageFinal: false, fallbackSeen: false, assistantContent: [], handoff: null, citations: 0, complete: false })).resolves.toMatchObject({ done: true });
    expect(returned).toBe(1);
  });
});

describe('result type', () => {
  it('is the documented shape', async () => {
    const { result } = await run(recorded('handoff'));
    const r: Result = result;
    expect(Object.keys(r).sort()).toEqual(['assistantContent', 'citations', 'complete', 'fallbackSeen', 'handoff', 'usage', 'usageFinal']);
  });
});

describe('usageFinal', () => {
  it('is true on a normal stream, a refusal and a max_tokens stop (each has a message_delta usage)', async () => {
    for (const reason of ['end_turn', 'refusal', 'max_tokens']) {
      const { result } = await run([start(), ...text(0, 'a'), ...stop(reason, { output_tokens: 77 })]);
      expect(result.usageFinal, reason).toBe(true);
      expect(result.usage?.output_tokens).toBe(77);
    }
  });

  it('is false when the stream is cut after message_start (usage is non-null but only a placeholder)', async () => {
    const { result } = await run([start(), ...text(0, 'a')]);
    expect(result.usage).not.toBeNull();
    expect(result.usageFinal).toBe(false);
  });

  it('is false when message_delta carries no usable output_tokens, and when no usage was seen at all', async () => {
    const noOutput = await run([start(), ...text(0, 'a'), { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 10, output_tokens: null } }, { type: 'message_stop' }]);
    expect(noOutput.result.usageFinal).toBe(false);
    const none = await run([]);
    expect(none.result.usageFinal).toBe(false);
  });
});

describe('fallbackSeen', () => {
  const fallbackBlock = (index: number) => ({
    type: 'content_block_start',
    index,
    content_block: { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-sonnet-5-5' }, trigger: { type: 'refusal', category: null } },
  });
  const iteration = (type: string) => ({ type, model: 'm', input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 });

  it('is false on an ordinary stream, including one with a single message iteration', async () => {
    expect((await run(recorded('cited-answer'))).result.fallbackSeen).toBe(false);
    const { result } = await run([start(), ...text(0, 'a'), ...stop('end_turn', { output_tokens: 5, iterations: [iteration('message')] })]);
    expect(result.fallbackSeen).toBe(false);
  });

  it('is true when a fallback content block starts', async () => {
    const { result } = await run([start(), fallbackBlock(0), blockStop(0), ...citedText(1, 0, 'x', 'a'), ...stop()]);
    expect(result.fallbackSeen).toBe(true);
    expect(result.complete).toBe(true);
  });

  it('is true when usage.iterations has a fallback_message entry, with no fallback block', async () => {
    const { result } = await run([start(), ...citedText(0, 0, 'x', 'a'), ...stop('end_turn', { output_tokens: 5, iterations: [iteration('message'), iteration('fallback_message')] })]);
    expect(result.fallbackSeen).toBe(true);
  });

  it('is true when usage.iterations has a lone fallback_message entry', async () => {
    const { result } = await run([start(), ...citedText(0, 0, 'x', 'a'), ...stop('end_turn', { output_tokens: 5, iterations: [iteration('fallback_message')] })]);
    expect(result.fallbackSeen).toBe(true);
  });

  it('is true when usage.iterations lists more than one attempt (a declined hop is a message entry)', async () => {
    const { result } = await run([start(), ...citedText(0, 0, 'x', 'a'), ...stop('end_turn', { output_tokens: 5, iterations: [iteration('message'), iteration('message')] })]);
    expect(result.fallbackSeen).toBe(true);
  });

  it('stays true when the stream later dies, and ignores a malformed iterations value', async () => {
    const died = await run([start(), fallbackBlock(0), blockStop(0), ...text(1, 'a')], docs, { throwAfter: new Error('x') });
    expect(died.result).toMatchObject({ fallbackSeen: true, complete: false });
    for (const iterations of ['x', 5, null, [null, 3, 'fallback_message'], {}]) {
      const { result } = await run([start(), ...citedText(0, 0, 'x', 'a'), ...stop('end_turn', { output_tokens: 5, iterations })]);
      expect(result.fallbackSeen).toBe(false);
    }
  });
});

describe('citation text cap', () => {
  it('sends at most 500 characters of cited text (with an ellipsis) but numbers by the full text', async () => {
    const long = 'a'.repeat(500) + 'b'.repeat(300);
    const longOther = 'a'.repeat(500) + 'c'.repeat(300); // same first 500 characters, different span
    const { events, result } = await run([
      start(),
      ...citedText(0, 0, long, 'x'),
      ...citedText(1, 0, longOther, 'y'),
      ...citedText(2, 0, long, 'z'),
      ...citedText(3, 0, 'd'.repeat(500), 'w'),
      ...stop(),
    ]);
    const cites = events.filter((e) => e.type === 'citation');
    expect(cites.map((c) => c.n)).toEqual([1, 2, 1, 3]);
    expect(cites[0]!.citedText).toBe(`${'a'.repeat(500)}…`);
    expect(cites[0]!.citedText).toHaveLength(501);
    expect(cites[3]!.citedText).toBe('d'.repeat(500)); // exactly 500: untouched
    expect(result.citations).toBe(3);
  });
});

describe('readCitation (the one validity rule for a citation delta)', () => {
  it('accepts an integer document index inside the document count and a string cited_text', () => {
    expect(readCitation({ document_index: 0, cited_text: 'a' }, 2)).toEqual({ index: 0, citedText: 'a' });
    expect(readCitation({ document_index: 1, cited_text: '' }, 2)).toEqual({ index: 1, citedText: '' });
  });

  it.each([
    [{ document_index: 2, cited_text: 'a' }, 2],
    [{ document_index: -1, cited_text: 'a' }, 2],
    [{ document_index: 0.5, cited_text: 'a' }, 2],
    [{ document_index: '0', cited_text: 'a' }, 2],
    [{ document_index: 0, cited_text: 1 }, 2],
    [{ document_index: 0 }, 2],
    [{ document_index: 0, cited_text: 'a' }, 0],
    [null, 2],
    ['x', 2],
  ])('rejects %j (%i documents)', (raw, count) => {
    expect(readCitation(raw, count)).toBeNull();
  });
});
