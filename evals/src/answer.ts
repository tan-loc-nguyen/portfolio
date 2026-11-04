import type Anthropic from '@anthropic-ai/sdk';
import { readCitation } from '@portfolio/shared/chat';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Model text cannot look like a mark: `⟦ ⟧ ⟪ ⟫` are stripped, `[12]` becomes `(12)`. */
const neutralise = (text: string): string => text.replace(/[⟦⟧⟪⟫]/g, '').replace(/\[(\d+)\]/g, '($1)');

type Block = { text: string; citations: string[] };

/**
 * The answer with `⟪ ⟫` spans and `⟦n⟧` marks on cited text blocks, for the judge (D19); built from raw SDK events,
 * since the browser stream drops block boundaries.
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

/** Wraps `client` so every raw stream event goes to `sink`; `errors` gets SDK errors `runChatTurn` swallows. */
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
