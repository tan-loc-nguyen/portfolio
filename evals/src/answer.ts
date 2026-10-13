import type Anthropic from '@anthropic-ai/sdk';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

type Block = { text: string; citations: string[] };

/**
 * The assistant's answer with citation marks, for the judge (D19: "does any sentence WITHOUT a citation state a fact?").
 *
 * The API attaches citations to a whole text content block: a block with `citations_delta`s is the text those citations
 * support, and a block without them is uncited text. The browser-facing `ChatEvent` stream drops the block boundaries, so
 * placement is done on the raw SDK events, which `tapStreams` records. Rule: after every text block that carried at
 * least one citation, put `[n]` for each distinct citation of the block (n = order of first appearance over the whole
 * answer, key = document index + cited text, as in `translateStream`), directly after the block's last non-blank
 * character (before trailing whitespace such as "\n\n"). Blocks without citations, thinking and tool blocks get no mark.
 * It does not matter whether the recorded `citations_delta` comes before or after the block's text (it comes first in
 * the recordings): the mark goes after the block's text either way.
 *
 * Removing the marks gives exactly the text the code checks see (the joined `text_delta`s of text blocks).
 */
export function markCitations(events: Iterable<unknown>): string {
  const open = new Map<number, Block>();
  const numbers = new Map<string, number>();
  let out = '';

  const close = (block: Block): void => {
    const body = block.text.trimEnd();
    if (body === '' || block.citations.length === 0) {
      out += block.text;
      return;
    }
    out += body + block.citations.map((key) => `[${numbers.get(key)}]`).join('') + block.text.slice(body.length);
  };

  for (const event of events) {
    if (!isRec(event)) continue;
    const index = event['index'];
    if (event['type'] === 'content_block_start') {
      if (typeof index === 'number' && isRec(event['content_block']) && event['content_block']['type'] === 'text') open.set(index, { text: '', citations: [] });
    } else if (event['type'] === 'content_block_delta') {
      const block = typeof index === 'number' ? open.get(index) : undefined;
      const delta = event['delta'];
      if (block === undefined || !isRec(delta)) continue;
      if (delta['type'] === 'text_delta' && typeof delta['text'] === 'string') {
        block.text += delta['text'];
      } else if (delta['type'] === 'citations_delta' && isRec(delta['citation'])) {
        const { document_index: doc, cited_text: cited } = delta['citation'];
        if (typeof doc !== 'number' || typeof cited !== 'string') continue;
        const key = `${doc}\u0000${cited}`;
        if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
        if (!block.citations.includes(key)) block.citations.push(key);
      }
    } else if (event['type'] === 'content_block_stop') {
      const block = typeof index === 'number' ? open.get(index) : undefined;
      if (block !== undefined && typeof index === 'number') {
        open.delete(index);
        close(block);
      }
    }
  }
  // a stream cut before content_block_stop: keep the text (the turn is incomplete and fails anyway)
  for (const block of [...open].sort(([a], [b]) => a - b).map(([, v]) => v)) out += block.text;
  return out;
}

/**
 * A client whose `beta.messages.stream` hands every raw stream event to `sink` and otherwise behaves like `client`.
 * `runChatTurn` only reads the stream's async iterator and calls its `abort`, so a pass-through wrapper is enough.
 * The cast is the one place the wrapper's narrow shape meets the SDK's full `Beta` resource type.
 */
export function tapStreams(client: Pick<Anthropic, 'beta'>, sink: unknown[]): Pick<Anthropic, 'beta'> {
  const stream = (body: unknown, options: unknown) => {
    const inner = (client.beta.messages.stream as (b: unknown, o: unknown) => AsyncIterable<unknown> & { abort?: () => void })(body, options);
    return {
      abort: () => inner.abort?.(),
      async *[Symbol.asyncIterator]() {
        for await (const event of inner) {
          sink.push(event);
          yield event;
        }
      },
    };
  };
  return { beta: { messages: { stream } } } as unknown as Pick<Anthropic, 'beta'>;
}
