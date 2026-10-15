import type Anthropic from '@anthropic-ai/sdk';
import { readCitation } from '@portfolio/shared/chat';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Model text must not be able to look like a mark or a cited span: no `⟦ ⟧ ⟪ ⟫`, and `[12]` becomes `(12)`. */
const neutralise = (text: string): string => text.replace(/[⟦⟧⟪⟫]/g, '').replace(/\[(\d+)\]/g, '($1)');

type Block = { text: string; citations: string[] };

/**
 * The assistant's answer with citation marks, for the judge (D19: "does any sentence WITHOUT a citation state a fact?").
 * `docCount` is the number of documents in the request: a citation that `readCitation` rejects (the visitor never sees
 * it) is not a citation here either.
 *
 * The API attaches citations to a whole text content block: a block with `citations_delta`s is the text those citations
 * support, and a block without them is uncited text. The browser-facing `ChatEvent` stream drops the block boundaries, so
 * placement is done on the raw SDK events, which `tapStreams` records. Rule: every text block that carried at least one
 * valid citation is wrapped from its first to its last non-blank character in `⟪ ⟫` and followed by `⟦n⟧` for each
 * distinct citation of the block (n = order of first appearance over the whole answer, key = document index + cited
 * text, as in `translateStream`), before the block's trailing whitespace such as "\n\n". Blocks without citations,
 * thinking and tool blocks get neither. The span matters: an uncited sentence written right before a cited block is a
 * separate block, and without the opening `⟪` it would look like part of the cited text (Task 5.4, from real runs).
 *
 * The model's own text is untrusted (a visitor can ask it to write "[1]" after every sentence): the mark token `⟦n⟧` is
 * one the model text cannot contain (`⟦` and `⟧` are stripped from it) and a literal `[digits]` in it is turned into
 * `(digits)`, so only marks added here look like citations. The judge prompt says only `⟦n⟧` marks count.
 *
 * A cited block can hold several sentences (the API cites the whole span it copied); the judge is told that a whole
 * `⟪ ⟫` span is cited (Task 5.4: with the old mark-only rendering it flagged the first sentence of such a block).
 * It does not matter whether the recorded `citations_delta` comes before or after the block's text (it comes first in
 * the recordings): the mark goes after the block's text either way.
 *
 * Removing the marks and the `⟪ ⟫` gives exactly the text the code checks see (the joined `text_delta`s of text blocks).
 */
export function markCitations(events: Iterable<unknown>, docCount: number): string {
  const open = new Map<number, Block>();
  const numbers = new Map<string, number>();
  let out = '';

  const close = (block: Block): void => {
    const text = neutralise(block.text);
    const body = text.trimEnd();
    if (body === '' || block.citations.length === 0) {
      out += text;
      return;
    }
    const lead = body.length - body.trimStart().length;
    out += `${body.slice(0, lead)}⟪${body.slice(lead)}⟫${block.citations.map((key) => `⟦${numbers.get(key)}⟧`).join('')}${text.slice(body.length)}`;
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
        const read = readCitation(delta['citation'], docCount);
        if (read === null) continue;
        const key = `${read.index}\u0000${read.citedText}`;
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
  for (const block of [...open].sort(([a], [b]) => a - b).map(([, v]) => v)) out += neutralise(block.text);
  return out;
}

/**
 * A client whose `beta.messages.stream` hands every raw stream event to `sink` and otherwise behaves like `client`.
 * `runChatTurn` only reads the stream's async iterator and calls its `abort`, so a pass-through wrapper is enough.
 * `errors`, when given, receives every error the SDK stream throws (`runChatTurn` swallows it and ends the turn as incomplete,
 * so this is the only place the runner can learn that a turn failed on a 429 or a dropped connection).
 * The cast is the one place the wrapper's narrow shape meets the SDK's full `Beta` resource type.
 */
export function tapStreams(client: Pick<Anthropic, 'beta'>, sink: unknown[], errors?: unknown[]): Pick<Anthropic, 'beta'> {
  const stream = (body: unknown, options: unknown) => {
    const inner = (client.beta.messages.stream as (b: unknown, o: unknown) => AsyncIterable<unknown> & { abort?: () => void })(body, options);
    return {
      abort: () => inner.abort?.(),
      async *[Symbol.asyncIterator]() {
        try {
          for await (const event of inner) {
            sink.push(event);
            yield event;
          }
        } catch (error) {
          errors?.push(error);
          throw error;
        }
      },
    };
  };
  return { beta: { messages: { stream } } } as unknown as Pick<Anthropic, 'beta'>;
}
