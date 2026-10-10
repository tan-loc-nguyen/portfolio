import { LIMITS } from '../limits.ts';
import type { ModelId } from '../pricing.ts';

// Single source for the chat model (D32): changing it is a PR that runs the eval gate.
// Provisional until Task 5.4 picks the cheapest model that passes the evals (D19).
export const CHAT_MODEL: ModelId = 'claude-opus-5-5';

export type ChatConfig = {
  model: ModelId;
  maxTokens: number;
  // Chat is latency-sensitive and the answer is a lookup in the corpus: the lowest effort level.
  // Effort is supported on all three models (checked 2026-11-17 in the effort docs).
  effort: 'low';
};

export const CHAT_CONFIG: ChatConfig = { model: CHAT_MODEL, maxTokens: LIMITS.maxTokens, effort: 'low' };
