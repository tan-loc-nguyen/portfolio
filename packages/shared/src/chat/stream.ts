// Runtime-neutral: runs on Node and on Deno, so no `node:` imports, and the SDK is a type-only import.
import type Anthropic from '@anthropic-ai/sdk';
import { anchorOf } from '../corpus/schema.ts';
import type { CorpusDoc } from '../corpus/schema.ts';
import type { Usage } from '../pricing.ts';
import { orderDocs } from './prompt.ts';
import { HANDOFF_REASONS } from './types.ts';
import type { ChatEvent, HandoffReason } from './types.ts';

type RawEvent = Anthropic.Beta.Messages.BetaRawMessageStreamEvent;

export type StreamResult = {
  /**
   * Token usage the API reported (message_start merged with the cumulative message_delta), or null if none was seen.
   * Only meaningful when `usageFinal` is true: until the final message_delta, `output_tokens` is message_start's
   * placeholder (a few tokens), so a stream that dies early would look almost free.
   */
  usage: Usage | null;
  /**
   * True only once a message_delta usage (with output_tokens) was merged, i.e. `usage` is the API's final count.
   * Task 6.2 must treat `usage === null || !usageFinal` as UNKNOWN and settle the spend at max(seen, reserved),
   * in practice the reservation.
   */
  usageFinal: boolean;
  /**
   * True when a fallback model was involved: a `fallback` content block started, or `usage.iterations` has a
   * `fallback_message` entry or more than one entry (a declined hop). The docs do not say whether a declined hop's
   * tokens are inside the top-level usage, so Task 6.2 settles at max(actual, reserved), i.e. the reservation, when this is true.
   */
  fallbackSeen: boolean;
  /**
   * What Task 4.3 stores for this assistant turn: `[{ type: 'text', text }]` with every text block joined, and nothing
   * else (no citations, tool_use, thinking or fallback blocks, see the history design in prompt.ts). `[]` when the
   * answer had no text. For an incomplete answer it holds the partial text: the caller must not store it.
   */
  assistantContent: unknown[];
  /** The reason of the model's valid `offer_handoff` call, or null. The server's `safety_net` card is not reported here. */
  handoff: HandoffReason | null;
  /** Number of distinct citations (same document and cited text count once). */
  citations: number;
  /** True only for a finished answer: message_stop seen after stop_reason end_turn / tool_use / stop_sequence, no error. */
  complete: boolean;
};

// Partial tool-input JSON is buffered up to this many characters; the real input is `{"reason":"not_in_corpus"}`.
const MAX_TOOL_JSON = 2048;
// The citation event carries at most this many characters of the cited span (the full text still decides the number).
const MAX_CITED_TEXT = 500;
const FINISHED_STOP_REASONS: ReadonlySet<string> = new Set(['end_turn', 'tool_use', 'stop_sequence']);
const HANDOFF_TOOL_NAME = 'offer_handoff';

type Record_ = Record<string, unknown>;
const isRecord = (v: unknown): v is Record_ => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/**
 * The one validity rule for a `citations_delta` citation, used by stream translation and by the eval runner's citation
 * marks: the document index must be an integer inside the request's document count and the cited text a string. A
 * citation that fails it is never shown to the visitor, so it must never count as a citation anywhere.
 */
export function readCitation(raw: unknown, docCount: number): { index: number; citedText: string } | null {
  if (!isRecord(raw)) return null;
  const { document_index: index, cited_text: citedText } = raw;
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= docCount || typeof citedText !== 'string') return null;
  return { index, citedText };
}

type Block = { kind: 'text' } | { kind: 'other' } | { kind: 'tool'; name: string; json: string; overflow: boolean };

/** Pure event-by-event state machine; every method tolerates any input and never throws. */
class Translator {
  private readonly ordered: CorpusDoc[];
  private readonly blocks = new Map<number, Block>();
  private readonly citationNumbers = new Map<string, number>();
  private readonly textParts: string[] = [];
  private readonly usage: { input?: number; output?: number; cacheRead?: number; cacheCreation?: number } = {};
  private stopReason: string | null = null;
  private stopped = false;
  private failed = false;
  private usageFinal = false;
  private fallbackSeen = false;
  handoff: HandoffReason | null = null;

  constructor(docs: CorpusDoc[]) {
    // The request builder sends the documents in orderDocs order: a citation's document_index refers to that order.
    this.ordered = orderDocs(docs);
  }

  fail(): void {
    this.failed = true;
  }

  push(event: unknown): ChatEvent[] {
    try {
      return this.handle(event);
    } catch {
      return []; // a malformed event is dropped, never surfaced
    }
  }

  /** Events owed at the end of the stream: the safety net for a finished answer with no citation and no handoff. */
  finish(): ChatEvent[] {
    if (this.complete && this.citationNumbers.size === 0 && this.handoff === null) return [{ type: 'handoff', reason: 'safety_net' }];
    return [];
  }

  get complete(): boolean {
    return !this.failed && this.stopped && this.stopReason !== null && FINISHED_STOP_REASONS.has(this.stopReason);
  }

  result(): StreamResult {
    const text = this.textParts.join('');
    const { input, output, cacheRead, cacheCreation } = this.usage;
    const seen = input !== undefined || output !== undefined || cacheRead !== undefined || cacheCreation !== undefined;
    const usage: Usage | null = seen
      ? {
          input_tokens: input ?? 0,
          output_tokens: output ?? 0,
          ...(cacheRead !== undefined && { cache_read_input_tokens: cacheRead }),
          ...(cacheCreation !== undefined && { cache_creation_input_tokens: cacheCreation }),
        }
      : null;
    return {
      usage,
      usageFinal: this.usageFinal,
      fallbackSeen: this.fallbackSeen,
      assistantContent: text.trim() === '' ? [] : [{ type: 'text', text }],
      handoff: this.handoff,
      citations: this.citationNumbers.size,
      complete: this.complete,
    };
  }

  private handle(event: unknown): ChatEvent[] {
    if (!isRecord(event)) return [];
    switch (event.type) {
      case 'message_start':
        if (isRecord(event.message)) this.mergeUsage(event.message.usage);
        return [];
      case 'content_block_start':
        this.startBlock(event.index, event.content_block);
        return [];
      case 'content_block_delta':
        return typeof event.index === 'number' && isRecord(event.delta) ? this.delta(this.blocks.get(event.index), event.delta) : [];
      case 'content_block_stop':
        return this.stopBlock(event.index);
      case 'message_delta':
        if (isRecord(event.delta) && typeof event.delta.stop_reason === 'string') this.stopReason = event.delta.stop_reason;
        this.mergeUsage(event.usage);
        // message_delta carries the cumulative output count; message_start's output_tokens is only a placeholder.
        if (isRecord(event.usage) && count(event.usage.output_tokens) !== undefined) this.usageFinal = true;
        this.scanIterations(event.usage);
        return [];
      case 'message_stop':
        this.stopped = true;
        return [];
      case 'error':
        this.failed = true;
        return [];
      default:
        return []; // ping and any event type we do not know
    }
  }

  private mergeUsage(raw: unknown): void {
    if (!isRecord(raw)) return;
    // message_start carries the final input and cache counts; message_delta is cumulative and may hold null for fields it does not repeat.
    const next = {
      input: count(raw.input_tokens),
      output: count(raw.output_tokens),
      cacheRead: count(raw.cache_read_input_tokens),
      cacheCreation: count(raw.cache_creation_input_tokens),
    };
    for (const key of ['input', 'output', 'cacheRead', 'cacheCreation'] as const) {
      if (next[key] !== undefined) this.usage[key] = next[key];
    }
  }

  // usage.iterations lists every sampling attempt: a `fallback_message` entry is the fallback model that served the answer,
  // and with no server tools in play a second entry can only be a declined hop.
  private scanIterations(usage: unknown): void {
    const iterations = isRecord(usage) ? usage.iterations : undefined;
    if (!Array.isArray(iterations)) return;
    const entries = iterations.filter(isRecord);
    if (entries.length > 1 || entries.some((it) => it.type === 'fallback_message')) this.fallbackSeen = true;
  }

  private startBlock(index: unknown, block: unknown): void {
    if (typeof index !== 'number' || !isRecord(block)) return;
    if (block.type === 'fallback') this.fallbackSeen = true;
    if (block.type === 'text') this.blocks.set(index, { kind: 'text' });
    else if (block.type === 'tool_use' && block.name === HANDOFF_TOOL_NAME) this.blocks.set(index, { kind: 'tool', name: block.name, json: '', overflow: false });
    else this.blocks.set(index, { kind: 'other' }); // thinking, redacted_thinking, fallback, other tools, ...
  }

  // A delta only counts for a block that started and has not stopped yet: a stray or late delta (e.g. text after a
  // thinking block) never leaks into the answer.
  private delta(block: Block | undefined, delta: Record_): ChatEvent[] {
    if (block === undefined) return [];
    switch (delta.type) {
      case 'text_delta':
        if (block.kind !== 'text' || typeof delta.text !== 'string' || delta.text === '') return [];
        this.textParts.push(delta.text);
        return [{ type: 'text', text: delta.text }];
      case 'citations_delta':
        return block.kind === 'text' ? this.citation(delta.citation) : [];
      case 'input_json_delta':
        if (block.kind === 'tool' && !block.overflow && typeof delta.partial_json === 'string') {
          block.json += delta.partial_json;
          if (block.json.length > MAX_TOOL_JSON) {
            block.overflow = true;
            block.json = '';
          }
        }
        return [];
      default:
        return []; // thinking_delta, signature_delta, ...
    }
  }

  private citation(raw: unknown): ChatEvent[] {
    const read = readCitation(raw, this.ordered.length);
    if (read === null) return [];
    const { index, citedText } = read;
    const doc = this.ordered[index]!;
    const key = `${index}\u0000${citedText}`;
    const known = this.citationNumbers.get(key);
    const n = known ?? this.citationNumbers.size + 1;
    this.citationNumbers.set(key, n);
    // Numbering uses the full text; only what goes over the wire is capped.
    const shown = citedText.length > MAX_CITED_TEXT ? `${citedText.slice(0, MAX_CITED_TEXT)}…` : citedText;
    return [{ type: 'citation', n, slug: doc.slug, anchor: anchorOf(doc), citedText: shown }];
  }

  private stopBlock(index: unknown): ChatEvent[] {
    if (typeof index !== 'number') return [];
    const block = this.blocks.get(index);
    this.blocks.delete(index);
    if (block?.kind !== 'tool' || block.overflow || this.handoff !== null) return [];
    let input: unknown;
    try {
      input = JSON.parse(block.json);
    } catch {
      return []; // empty or truncated JSON
    }
    const reason = isRecord(input) ? input.reason : undefined;
    const valid = HANDOFF_REASONS.find((r) => r === reason);
    if (valid === undefined) return [];
    this.handoff = valid;
    return [{ type: 'handoff', reason: valid }];
  }
}

/**
 * Translates the model's raw stream into the events the browser receives (D11, D12, D16). Never throws to its consumer:
 * a throwing source ends the answer as incomplete. If the consumer stops iterating, the source's `return()` is called
 * so the model call is aborted. A `source.next()` that never settles (a stalled connection) cannot be interrupted by
 * `return()`: the caller (Task 4.3) must own an AbortController and the timeouts that end the underlying request.
 */
export async function* translateStream(events: AsyncIterable<RawEvent>, docs: CorpusDoc[]): AsyncGenerator<ChatEvent, StreamResult> {
  const translator = new Translator(docs);
  const source = events[Symbol.asyncIterator]();
  let sourceDone = false;
  try {
    for (;;) {
      let step: IteratorResult<RawEvent>;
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
        // aborting is best effort
      }
    }
  }
  for (const out of translator.finish()) yield out;
  return translator.result();
}
