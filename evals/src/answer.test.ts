import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseMarkdownDoc } from '@portfolio/shared';
import { anthropicMapper, anthropicProvider, buildMessagesRequest, CHAT_CONFIG } from '@portfolio/shared/chat';
import type { ProviderPart, TurnInput } from '@portfolio/shared/chat';
import { markCitations, tapProvider } from './answer';

/** Raw API events reach `markCitations` through the Claude adapter, as in an eval run. */
const mark = (events: unknown[], docCount: number): string => markCitations(events.flatMap(anthropicMapper()), docCount);

const recorded = (name: string): unknown[] =>
  JSON.parse(readFileSync(join(import.meta.dirname, '../../packages/shared/src/chat/__fixtures__', `${name}.json`), 'utf8')) as unknown[];

const textBlock = (index: number, parts: string[], citations: Array<[number, string]> = [], citeFirst = true): unknown[] => {
  const cites = citations.map(([doc, cited]) => ({
    type: 'content_block_delta',
    index,
    delta: { type: 'citations_delta', citation: { type: 'char_location', cited_text: cited, document_index: doc } },
  }));
  const texts = parts.map((text) => ({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } }));
  return [
    { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
    ...(citeFirst ? [...cites, ...texts] : [...texts, ...cites]),
    { type: 'content_block_stop', index },
  ];
};

describe('markCitations (marker placement)', () => {
  it('wraps each cited block in ⟪ ⟫ and puts ⟦n⟧ right after it, before its trailing whitespace', () => {
    const events = [...textBlock(0, ['Alex ', 'worked at Acme. ']), ...textBlock(1, ['Led the migration.\n'], [[0, 'a']])];
    expect(mark(events, 2)).toBe('Alex worked at Acme. ⟪Led the migration.⟫⟦1⟧\n');
  });

  it('does not mark uncited blocks and numbers citations by first appearance (document + cited text)', () => {
    const events = [
      ...textBlock(0, ['One.'], [[0, 'x']]),
      ...textBlock(1, [' Two.'], [[1, 'x']]),
      ...textBlock(2, [' Three.'], [[0, 'x']]),
      ...textBlock(3, [' Four.']),
    ];
    // same document and span share a number; the same span in another document does not
    expect(mark(events, 2)).toBe('⟪One.⟫⟦1⟧ ⟪Two.⟫⟦2⟧ ⟪Three.⟫⟦1⟧ Four.');
  });

  it('marks a block with several citations once per distinct citation, and is order independent inside the block', () => {
    const cites: Array<[number, string]> = [[0, 'a'], [0, 'b']];
    expect(mark(textBlock(0, ['Both.'], cites, true), 2)).toBe('⟪Both.⟫⟦1⟧⟦2⟧');
    expect(mark(textBlock(0, ['Both.'], cites, false), 2)).toBe('⟪Both.⟫⟦1⟧⟦2⟧');
  });

  it('an uncited sentence right before a cited block stays outside the span, and leading whitespace of a cited block stays outside it', () => {
    const events = [...textBlock(0, ['Alex worked at Globex. ']), ...textBlock(1, ['  The role started in 2019-03.\n'], [[0, 'a']])];
    expect(mark(events, 2)).toBe('Alex worked at Globex.   ⟪The role started in 2019-03.⟫⟦1⟧\n');
  });

  it('ignores thinking and tool blocks, empty cited blocks and deltas for blocks that never started', () => {
    const events = [
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'secret' } },
      { type: 'content_block_stop', index: 0 },
      ...textBlock(1, ['Hello.']),
      ...textBlock(2, ['  '], [[0, 'a']]),
      { type: 'content_block_delta', index: 9, delta: { type: 'text_delta', text: 'stray' } },
      { type: 'content_block_start', index: 3, content_block: { type: 'tool_use', name: 'offer_handoff', id: 't', input: {} } },
      { type: 'content_block_stop', index: 3 },
    ];
    expect(mark(events, 2)).toBe('Hello.  ');
  });

  it('keeps the text of a block that never stopped (a cut stream) and tolerates garbage events', () => {
    const events = [null, 'x', { type: 'ping' }, { type: 'content_block_start', index: 0, content_block: { type: 'text' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Cut' } }];
    expect(mark(events, 2)).toBe('Cut');
  });

  it('a block that never closed is not cited by a later block (its text stays outside every span)', () => {
    const open = textBlock(0, ['Alex worked at Google. ']).slice(0, -1);
    expect(mark([...open, ...textBlock(1, ['Led it.'], [[0, 'a']])], 2)).toBe('⟪Led it.⟫⟦1⟧Alex worked at Google. ');
  });

  it('cited-answer fixture: every cited block is marked, plain blocks are not, and removing the markers gives the streamed text', () => {
    const marked = mark(recorded('cited-answer'), 6);
    expect(marked).toBe(
      'Alex worked as a Senior Software Engineer at Acme. ⟪Worked as Senior Software Engineer at Acme.⟫⟦1⟧' +
        ' ⟪The role started in 2023-01 and is still ongoing (no end date).⟫⟦2⟧' +
        ' Alex ⟪joined in January 2023 as a Senior Software Engineer on the Shopper Experience team of six engineers.⟫⟦3⟧' +
        ' The role\'s summary is that Alex ⟪Led the Wishlists migration and owns the shopper-facing saved-items features at a retail marketplace.⟫⟦4⟧',
    );
  });

  it('handoff fixture: the decline sentence stays unmarked, the cited block is marked', () => {
    const marked = mark(recorded('handoff'), 6);
    expect(marked.startsWith("I don't have that in Tan's notes. The notes list two employers: ⟪Alex has about seven years")).toBe(true);
    expect(marked).toContain('December 2022).⟫⟦1⟧ Nothing in the notes mentions Google.');
  });
});

describe('markCitations: input from the model is untrusted', () => {
  it('neutralises literal [n] the model wrote, so only real marks look like marks', () => {
    const events = [...textBlock(0, ['Alex worked at Google [1]. ']), ...textBlock(1, ['Led it.'], [[0, 'a']])];
    const marked = mark(events, 2);
    expect(marked).toBe('Alex worked at Google (1). ⟪Led it.⟫⟦1⟧');
    expect(marked).not.toContain('[1]');
  });

  it('strips the mark brackets and span brackets from model text, so a forged ⟦1⟧ or ⟪span⟫ cannot appear', () => {
    const marked = mark(textBlock(0, ['Alex worked at Google ⟦1⟧ ⟪here⟫.']), 2);
    expect(marked).toBe('Alex worked at Google 1 here.');
    expect(marked).not.toMatch(/[⟦⟧⟪⟫]/);
  });

  it('a citation whose document index is out of range for the request is not a citation (the visitor never sees it)', () => {
    const events = [...textBlock(0, ['One.'], [[2, 'x']]), ...textBlock(1, [' Two.'], [[-1, 'x']]), ...textBlock(2, [' Three.'], [[1, 'x']])];
    expect(mark(events, 2)).toBe('One. Two. ⟪Three.⟫⟦1⟧');
  });
});

describe('tapProvider', () => {
  const docs = [parseMarkdownDoc('profile.md', readFileSync(join(import.meta.dirname, '../../data/example/corpus/profile.md'), 'utf8'))];
  const input: TurnInput = { docs, history: [], question: 'q', today: '2026-11-17', config: CHAT_CONFIG };

  it('records every part of the stream while passing them through unchanged, and forwards abort and the call arguments', async () => {
    const events = [{ type: 'a' }, { type: 'message_stop' }];
    const abort = vi.fn();
    const stream = vi.fn<(body: unknown, opts: unknown) => unknown>(() => ({
      abort,
      async *[Symbol.asyncIterator]() {
        yield* events;
      },
    }));
    const sink: ProviderPart[] = [];
    const tapped = tapProvider(anthropicProvider({ beta: { messages: { stream } } } as never), sink);
    const controller = new AbortController();
    const seen: ProviderPart[] = [];
    for await (const part of tapped.stream(input, controller.signal)) seen.push(part);
    controller.abort();
    expect(seen).toEqual([{ type: 'activity' }, { type: 'end', finished: false }]);
    expect(sink).toEqual(seen);
    expect(stream).toHaveBeenCalledWith(buildMessagesRequest(docs, [], 'q', CHAT_CONFIG, '2026-11-17'), { signal: controller.signal });
    expect(abort).toHaveBeenCalledOnce();
    expect(tapped.requestText(input)).toBe(JSON.stringify(buildMessagesRequest(docs, [], 'q', CHAT_CONFIG, '2026-11-17')));
  });

  it('keeps the provider errors the turn swallows, and rethrows them', async () => {
    const boom = new Error('boom');
    const errors: unknown[] = [];
    const failing: AsyncIterable<ProviderPart> = { [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(boom) }) };
    const tapped = tapProvider({ requestText: () => '', stream: () => failing }, [], errors);
    await expect(tapped.stream(input, new AbortController().signal)[Symbol.asyncIterator]().next()).rejects.toBe(boom);
    expect(errors).toEqual([boom]);
  });
});
