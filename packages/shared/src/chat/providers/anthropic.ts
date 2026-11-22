// Claude on the direct Anthropic SDK (native citations). Runtime-neutral (Node and Deno): the SDK is a type-only import.
import type Anthropic from '@anthropic-ai/sdk';
import type { Usage } from '../../pricing.ts';
import { buildMessagesRequest } from '../prompt.ts';
import { isDocIndex } from '../stream.ts';
import { HANDOFF_REASONS } from '../types.ts';
import type { ChatProvider, ProviderPart, TurnInput } from './types.ts';

// partial tool-input JSON buffer cap; the real input is `{"reason":"not_in_corpus"}`
const MAX_TOOL_JSON = 2048;
const FINISHED_STOP_REASONS: ReadonlySet<string> = new Set(['end_turn', 'tool_use', 'stop_sequence']);
const HANDOFF_TOOL_NAME = 'offer_handoff';

type Record_ = Record<string, unknown>;
const isRecord = (v: unknown): v is Record_ => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/** Valid citation: integer document index within the count and string text. */
export function readCitation(raw: unknown, docCount = Number.POSITIVE_INFINITY): { index: number; citedText: string } | null {
  if (!isRecord(raw)) return null;
  const { document_index: index, cited_text: citedText } = raw;
  if (!isDocIndex(index, docCount) || typeof citedText !== 'string') return null;
  return { index, citedText };
}

type Block = { kind: 'text' } | { kind: 'other' } | { kind: 'tool'; json: string; overflow: boolean };

/** Raw API events to parts, one mapper per stream; tolerates any input and never throws. */
export function anthropicMapper(): (event: unknown) => ProviderPart[] {
  const blocks = new Map<number, Block>();
  const seen: { input?: number; output?: number; cacheRead?: number; cacheCreation?: number } = {};
  let stopReason: string | null = null;

  const usagePart = (raw: unknown, final: boolean): ProviderPart[] => {
    if (!isRecord(raw)) return [];
    // message_delta is cumulative and may hold null for fields it does not repeat
    const next = {
      input: count(raw.input_tokens),
      output: count(raw.output_tokens),
      cacheRead: count(raw.cache_read_input_tokens),
      cacheCreation: count(raw.cache_creation_input_tokens),
    };
    for (const key of ['input', 'output', 'cacheRead', 'cacheCreation'] as const) {
      if (next[key] !== undefined) seen[key] = next[key];
    }
    const { input, output, cacheRead, cacheCreation } = seen;
    if (input === undefined && output === undefined && cacheRead === undefined && cacheCreation === undefined) return [];
    const usage: Usage = {
      input_tokens: input ?? 0,
      output_tokens: output ?? 0,
      ...(cacheRead !== undefined && { cache_read_input_tokens: cacheRead }),
      ...(cacheCreation !== undefined && { cache_creation_input_tokens: cacheCreation }),
    };
    return [{ type: 'usage', usage, final }];
  };

  // a `fallback_message` entry served the answer; a second one is a declined hop
  const iterationParts = (usage: unknown): ProviderPart[] => {
    const iterations = isRecord(usage) ? usage.iterations : undefined;
    if (!Array.isArray(iterations)) return [];
    const entries = iterations.filter(isRecord);
    return entries.length > 1 || entries.some((it) => it.type === 'fallback_message') ? [{ type: 'fallback' }] : [];
  };

  const startBlock = (index: unknown, block: unknown): ProviderPart[] => {
    if (typeof index !== 'number' || !isRecord(block)) return [];
    if (block.type === 'text') blocks.set(index, { kind: 'text' });
    else if (block.type === 'tool_use' && block.name === HANDOFF_TOOL_NAME) blocks.set(index, { kind: 'tool', json: '', overflow: false });
    else blocks.set(index, { kind: 'other' }); // thinking, redacted_thinking, fallback, other tools, ...
    if (block.type === 'text') return [{ type: 'text_start' }];
    return block.type === 'fallback' ? [{ type: 'fallback' }] : [];
  };

  // a stray or late delta (text after a thinking block) must not leak into the answer
  const delta = (block: Block | undefined, d: Record_): ProviderPart[] => {
    if (block === undefined) return [];
    switch (d.type) {
      case 'text_delta':
        return block.kind === 'text' && typeof d.text === 'string' && d.text !== '' ? [{ type: 'text', text: d.text }] : [];
      case 'citations_delta': {
        const read = block.kind === 'text' ? readCitation(d.citation) : null;
        return read === null ? [] : [{ type: 'citation', docIndex: read.index, citedText: read.citedText }];
      }
      case 'input_json_delta':
        if (block.kind === 'tool' && !block.overflow && typeof d.partial_json === 'string') {
          block.json += d.partial_json;
          if (block.json.length > MAX_TOOL_JSON) {
            block.overflow = true;
            block.json = '';
          }
        }
        return [];
      default:
        return []; // thinking_delta, signature_delta, ...
    }
  };

  const stopBlock = (index: unknown): ProviderPart[] => {
    if (typeof index !== 'number') return [];
    const block = blocks.get(index);
    blocks.delete(index);
    if (block?.kind === 'text') return [{ type: 'text_end' }];
    if (block?.kind !== 'tool' || block.overflow) return [];
    let input: unknown;
    try {
      input = JSON.parse(block.json);
    } catch {
      return []; // empty or truncated JSON
    }
    const reason = isRecord(input) ? input.reason : undefined;
    const valid = HANDOFF_REASONS.find((r) => r === reason);
    return valid === undefined ? [] : [{ type: 'handoff', reason: valid }];
  };

  const map = (event: unknown): ProviderPart[] => {
    if (!isRecord(event)) return [];
    switch (event.type) {
      case 'message_start':
        return isRecord(event.message) ? usagePart(event.message.usage, false) : [];
      case 'content_block_start':
        return startBlock(event.index, event.content_block);
      case 'content_block_delta':
        return typeof event.index === 'number' && isRecord(event.delta) ? delta(blocks.get(event.index), event.delta) : [];
      case 'content_block_stop':
        return stopBlock(event.index);
      case 'message_delta':
        if (isRecord(event.delta) && typeof event.delta.stop_reason === 'string') stopReason = event.delta.stop_reason;
        // fallback first: a final usage must never be taken without it. message_start's output_tokens is only a placeholder
        return [...iterationParts(event.usage), ...usagePart(event.usage, isRecord(event.usage) && count(event.usage.output_tokens) !== undefined)];
      case 'message_stop':
        return [{ type: 'end', finished: stopReason !== null && FINISHED_STOP_REASONS.has(stopReason) }];
      case 'error':
        return [{ type: 'error' }];
      default:
        return []; // ping and any event type we do not know
    }
  };

  return (event) => {
    let parts: ProviderPart[];
    try {
      parts = map(event);
    } catch {
      parts = []; // a malformed event is dropped, never surfaced
    }
    return parts.length > 0 ? parts : [{ type: 'activity' }];
  };
}

/** A raw event stream as parts; the source's errors pass through, and stopping early stops the source. */
export async function* anthropicParts(events: AsyncIterable<unknown>): AsyncGenerator<ProviderPart> {
  const map = anthropicMapper();
  for await (const event of events) yield* map(event);
}

/** `beta`: the request carries beta-only `fallbacks`/`betas`. The client must not retry (`maxRetries: 0` in the function). */
export function anthropicProvider(client: Pick<Anthropic, 'beta'>): ChatProvider {
  const build = (i: TurnInput) => buildMessagesRequest(i.docs, i.history, i.question, i.config, i.today);
  return {
    requestText: (input) => JSON.stringify(build(input)),
    stream(input, signal) {
      const request = build(input);
      return (async function* () {
        const sdk = client.beta.messages.stream(request, { signal });
        const abort = (): void => {
          try {
            sdk.abort?.();
          } catch {
            // best effort
          }
        };
        signal.addEventListener('abort', abort, { once: true });
        yield* anthropicParts(sdk);
      })();
    },
  };
}
