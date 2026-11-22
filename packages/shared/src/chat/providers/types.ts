// The one interface between the chat core and a model provider (spec 7.7). Runtime-neutral.
import type { CorpusDoc } from '../../corpus/schema.ts';
import type { Usage } from '../../pricing.ts';
import type { ChatConfig } from '../config.ts';
import type { HandoffReason, StoredTurn } from '../types.ts';

export type TurnInput = {
  docs: CorpusDoc[];
  history: StoredTurn[];
  question: string;
  /** UTC date `YYYY-MM-DD`; becomes prompt text. */
  today: string;
  config: ChatConfig;
};

export type ProviderPart =
  /** A wire event with nothing else to say: it keeps the idle timer alive and proves the stream started. */
  | { type: 'activity' }
  | { type: 'text'; text: string }
  /** `docIndex` is into `orderDocs(docs)`; it belongs to the open text block and may come before or after that text. */
  | { type: 'citation'; docIndex: number; citedText: string }
  /** Opens and closes a text block, so the eval judge can mark the cited text; text never closed is not cited. */
  | { type: 'text_start' }
  | { type: 'text_end' }
  | { type: 'handoff'; reason: HandoffReason }
  /** A cumulative snapshot, the last one wins; `final` once the output tokens are the real count. */
  | { type: 'usage'; usage: Usage; final: boolean; /** the provider's own price of the turn */ reportedCostUsd?: number }
  /** Another model took part, so `usage` may not cover the turn: it settles at the reservation. */
  | { type: 'fallback' }
  /** A failure reported inside the stream: the answer is incomplete, reading goes on. */
  | { type: 'error' }
  /** Only when the provider confirms the stream is over; `finished` means the model completed its answer. */
  | { type: 'end'; finished: boolean };

export interface ChatProvider {
  /** The request exactly as `stream` sends it, as text, to price the reservation. Throws if it cannot be built. */
  requestText(input: TurnInput): string;
  /**
   * One possibly-billed attempt: no retries. Throws synchronously only for an unbuildable request; calls nothing before the
   * first read. Yields at least one part per wire event and none before the first. A thrown error carries `status` only when
   * the HTTP request itself was refused, never for a failure inside a 200 stream (a refusal status releases the reservation).
   */
  stream(input: TurnInput, signal: AbortSignal): AsyncIterable<ProviderPart>;
}
