// Claude with native citations, through the AI SDK's request and transport. Only the raw wire events are read: the SDK's
// parsed parts are ignored. Runtime-neutral (Node and Deno): the AI SDK is a type-only import, the caller builds the model.
import type { LanguageModelV4CallOptions, LanguageModelV4FilePart, LanguageModelV4Message, LanguageModelV4TextPart } from '@ai-sdk/provider';
import type { Usage } from '../../pricing.ts';
import { buildMessagesRequest } from '../prompt.ts';
import type { ClaudeDocumentBlock, ClaudeMessage, ClaudeRequest, ClaudeTextBlock } from '../prompt.ts';
import { isDocIndex } from '../stream.ts';
import { HANDOFF_TOOL_NAME, MAX_TOOL_JSON, handoffReason } from './handoff.ts';
import { callModel } from './modelCall.ts';
import type { FetchFn, ModelFactory } from './modelCall.ts';
import type { ChatProvider, ProviderPart, TurnInput } from './types.ts';

const FINISHED_STOP_REASONS: ReadonlySet<string> = new Set(['end_turn', 'tool_use', 'stop_sequence']);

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
    const reason = handoffReason(block.json);
    return reason === null ? [] : [{ type: 'handoff', reason }];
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

/** What shapes Claude's wire request besides the call options; the fingerprint covers both. */
export const ANTHROPIC_WIRE = { library: '@ai-sdk/anthropic', headers: { 'anthropic-version': '2026-10-21' } } as const;

const cacheControl = (block: ClaudeTextBlock | ClaudeDocumentBlock) => block.cache_control && { cacheControl: { ...block.cache_control } };

const userPart = (block: ClaudeTextBlock | ClaudeDocumentBlock): LanguageModelV4TextPart | LanguageModelV4FilePart =>
  block.type === 'document'
    ? {
        type: 'file',
        mediaType: block.source.media_type,
        filename: block.title,
        data: { type: 'text', text: block.source.data },
        providerOptions: { anthropic: { title: block.title, context: block.context, citations: block.citations, ...cacheControl(block) } },
      }
    : { type: 'text', text: block.text, ...(block.cache_control && { providerOptions: { anthropic: { ...cacheControl(block) } } }) };

const message = ({ role, content }: ClaudeMessage): LanguageModelV4Message =>
  role === 'user' ? { role, content: content.map(userPart) } : { role, content: content.map((block) => userPart(block) as LanguageModelV4TextPart) };

/** `prompt.ts` stays the source of truth: its request as AI SDK call options. */
export function claudeCallOptions(request: ClaudeRequest): LanguageModelV4CallOptions {
  return {
    prompt: [{ role: 'system', content: request.system }, ...request.messages.map(message)],
    tools: request.tools.map((tool) => ({ type: 'function', name: tool.name, description: tool.description, inputSchema: tool.input_schema as Record<string, unknown> })),
    maxOutputTokens: request.max_tokens,
    providerOptions: {
      anthropic: {
        // else the SDK adds `eager_input_streaming` to the tool, which is part of the cached prefix
        toolStreaming: false,
        ...(request.output_config && { effort: request.output_config.effort }),
        ...(request.betas && { anthropicBeta: request.betas }),
        ...(request.fallbacks && { fallbacks: request.fallbacks }),
      },
    },
  };
}

/** A broken body ends cleanly and `onCut` is told: a break behind unread data makes the SDK drop it all (text, usage). */
function holdCut(response: Response, onCut: (cause: unknown) => void): Response {
  if (response.body === null) return response;
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (error) {
          onCut(error);
          controller.close();
        }
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
  return new Response(body, { status: response.status, headers: response.headers });
}

// a label for the log, never a message: a wire event could echo the request
const wireError = (name: string): Error => Object.assign(new Error(name), { name });

/** `createModel` must give an Anthropic Messages model that uses the fetch it is given (`doStream` has no retries). */
export function anthropicProvider(createModel: ModelFactory, baseFetch: FetchFn = (url, init) => fetch(url, init)): ChatProvider {
  const build = (i: TurnInput) => buildMessagesRequest(i.docs, i.history, i.question, i.config, i.today);
  return {
    requestText: (input) => JSON.stringify(build(input)),
    stream(input, signal) {
      const request = build(input);
      const options = claudeCallOptions(request);
      return (async function* () {
        let cut: { cause: unknown } | undefined;
        const send: FetchFn = async (url, init) => {
          const response = await baseFetch(url, init);
          return response.ok ? holdCut(response, (cause) => (cut = { cause })) : response;
        };
        yield* callModel({ modelId: request.model, createModel, options, send, signal }, async function* (stream) {
          const map = anthropicMapper();
          // after `message_stop` the answer is whole: nothing later, event, break or error, changes it
          let stopped = false;
          let started = false;
          try {
            for await (const part of stream) {
              // every wire event arrives raw, before the SDK checks it against its schema
              if (part.type !== 'raw') continue;
              const event = part.rawValue;
              if (event === undefined) throw wireError('UnreadableFrame');
              if (isRecord(event)) {
                // a ping is not activity: it must not restart the idle timer or count as the stream starting
                if (event.type === 'ping') continue;
                // the SDK reads on past an error event
                if (event.type === 'error') throw wireError('StreamErrorEvent');
                // the SDK passes both on: a later `message_start` would replace the final usage with its placeholder
                if (stopped || (started && event.type === 'message_start')) {
                  yield { type: 'activity' };
                  continue;
                }
                if (event.type === 'message_start') started = true;
                if (event.type === 'message_stop') stopped = true;
              }
              yield* map(event);
            }
            if (cut !== undefined && !stopped) throw cut.cause;
          } catch (error) {
            if (!stopped) throw error;
          }
        });
      })();
    },
  };
}
