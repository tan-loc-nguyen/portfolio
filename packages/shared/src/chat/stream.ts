// Runtime-neutral (Node and Deno): no `node:` imports. Knows no provider: it reads `ProviderPart`s.
import { anchorOf } from '../corpus/schema.ts';
import type { CorpusDoc } from '../corpus/schema.ts';
import type { Usage } from '../pricing.ts';
import { orderDocs } from './prompt.ts';
import type { ProviderPart } from './providers/types.ts';
import type { ChatEvent, HandoffReason } from './types.ts';

export type StreamResult = {
  /** API usage, or null; meaningful only when `usageFinal` (before that output_tokens is a placeholder). */
  usage: Usage | null;
  /** True once a final message_delta merged; otherwise usage is UNKNOWN: settle at the reservation. */
  usageFinal: boolean;
  /** The provider's own price of the turn, sent with `usage`. */
  reportedCostUsd?: number;
  /** A fallback model was involved; its tokens may be outside `usage`, so settle at the reservation. */
  fallbackSeen: boolean;
  /** Stored assistant turn: joined text only, `[]` when empty; do not store an incomplete one. */
  assistantContent: unknown[];
  /** The model's handoff reason, or null (the server's `safety_net` card is not reported). */
  handoff: HandoffReason | null;
  /** Distinct citations (same document and text count once). */
  citations: number;
  /** Finished answer: the provider ended the stream on a completed answer, with no error. */
  complete: boolean;
};

// cap on cited-span characters sent (the full text still decides the number)
const MAX_CITED_TEXT = 500;

/** The one validity rule for a citation's document index (shared with the eval runner). */
export const isDocIndex = (index: unknown, docCount: number): index is number => typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < docCount;

/** Pure part-by-part state machine; every method tolerates any input and never throws. */
class Translator {
  private readonly ordered: CorpusDoc[];
  private readonly citationNumbers = new Map<string, number>();
  private readonly textParts: string[] = [];
  private usage: Usage | null = null;
  private finished = false;
  private failed = false;
  private usageFinal = false;
  private reportedCostUsd: number | undefined;
  private fallbackSeen = false;
  handoff: HandoffReason | null = null;

  constructor(docs: CorpusDoc[]) {
    // documents are sent in orderDocs order; docIndex refers to it
    this.ordered = orderDocs(docs);
  }

  fail(): void {
    this.failed = true;
  }

  push(part: ProviderPart): ChatEvent[] {
    try {
      return this.handle(part);
    } catch {
      return []; // a malformed part is dropped, never surfaced
    }
  }

  /** Safety net owed at the end: a finished answer with no citation and no handoff. */
  finish(): ChatEvent[] {
    if (this.complete && this.citationNumbers.size === 0 && this.handoff === null) return [{ type: 'handoff', reason: 'safety_net' }];
    return [];
  }

  get complete(): boolean {
    return !this.failed && this.finished;
  }

  result(): StreamResult {
    const text = this.textParts.join('');
    return {
      usage: this.usage,
      usageFinal: this.usageFinal,
      ...(this.reportedCostUsd !== undefined && { reportedCostUsd: this.reportedCostUsd }),
      fallbackSeen: this.fallbackSeen,
      assistantContent: text.trim() === '' ? [] : [{ type: 'text', text }],
      handoff: this.handoff,
      citations: this.citationNumbers.size,
      complete: this.complete,
    };
  }

  private handle(part: ProviderPart): ChatEvent[] {
    switch (part.type) {
      case 'text':
        if (typeof part.text !== 'string' || part.text === '') return [];
        this.textParts.push(part.text);
        return [{ type: 'text', text: part.text }];
      case 'citation':
        return this.citation(part.docIndex, part.citedText);
      case 'handoff':
        if (this.handoff !== null) return []; // only the first one counts
        this.handoff = part.reason;
        return [{ type: 'handoff', reason: part.reason }];
      case 'usage':
        this.usage = part.usage;
        this.reportedCostUsd = part.reportedCostUsd;
        if (part.final) this.usageFinal = true;
        return [];
      case 'fallback':
        this.fallbackSeen = true;
        return [];
      case 'error':
        this.failed = true;
        return [];
      case 'end':
        this.finished = part.finished;
        return [];
      default:
        return []; // activity, text_start, text_end
    }
  }

  private citation(index: number, citedText: string): ChatEvent[] {
    if (!isDocIndex(index, this.ordered.length) || typeof citedText !== 'string') return [];
    const doc = this.ordered[index]!;
    const key = `${index}\u0000${citedText}`;
    const known = this.citationNumbers.get(key);
    const n = known ?? this.citationNumbers.size + 1;
    this.citationNumbers.set(key, n);
    // numbering uses the full text; only the wire is capped
    const shown = citedText.length > MAX_CITED_TEXT ? `${citedText.slice(0, MAX_CITED_TEXT)}…` : citedText;
    return [{ type: 'citation', n, slug: doc.slug, anchor: anchorOf(doc), citedText: shown }];
  }
}

/** Provider parts to browser events (D11, D12, D16); never throws; a stalled `next()` needs the caller's AbortController. */
export async function* translateStream(parts: AsyncIterable<ProviderPart>, docs: CorpusDoc[]): AsyncGenerator<ChatEvent, StreamResult> {
  const translator = new Translator(docs);
  const source = parts[Symbol.asyncIterator]();
  let sourceDone = false;
  try {
    for (;;) {
      let step: IteratorResult<ProviderPart>;
      try {
        step = await source.next();
      } catch {
        translator.fail();
        sourceDone = true;
        break;
      }
      if (step.done === true) {
        sourceDone = true;
        break;
      }
      for (const out of translator.push(step.value)) yield out;
    }
  } finally {
    if (!sourceDone) {
      try {
        await source.return?.();
      } catch {
        // best effort
      }
    }
  }
  for (const out of translator.finish()) yield out;
  return translator.result();
}
