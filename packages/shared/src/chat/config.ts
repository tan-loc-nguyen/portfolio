import { LIMITS } from '../limits.ts';
import type { ModelId } from '../pricing.ts';

// Single source for the chat model (D32): changing it is a PR that runs the eval gate.
// Chosen in Task 5.4 from real eval runs (2026-11-17, fixture corpus, 30 cases x 3): Haiku 5.5 and Opus 5.5 each failed
// critical cases, Sonnet 5.5 passed every critical case 3/3 (see the commit message for the full table and the open items).
export const CHAT_MODEL: ModelId = 'claude-sonnet-5-5';

export type ChatConfig = {
  model: ModelId;
  maxTokens: number;
  // Chat is latency-sensitive and the answer is a lookup in the corpus: the lowest effort level.
  // Effort is supported on all three models (checked 2026-11-17 in the effort docs).
  effort: 'low';
};

export const CHAT_CONFIG: ChatConfig = { model: CHAT_MODEL, maxTokens: LIMITS.maxTokens, effort: 'low' };
