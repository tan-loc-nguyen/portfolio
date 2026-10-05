export type ModelId = 'claude-haiku-5-5' | 'claude-sonnet-5-5' | 'claude-opus-5-5';

export type Usage = {
  input_tokens: number; // uncached input only (the API reports cache tokens separately)
  output_tokens: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
};

// USD per 1M tokens. Checked 2026-11-17 against https://platform.claude.com/docs/en/about-claude/pricing
// cacheWrite is the 5-minute cache write price (1.25x input).
// Haiku 5.5 prices are for prompts up to 100,000 tokens; larger prompts cost 5x. The corpus prompt stays far below that (D14).
export const PRICES: Record<ModelId, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};

const PER = 1_000_000;
const HAIKU_LONG_PROMPT_TOKENS = 100_000;

export function costUsd(model: ModelId, usage: Usage): number {
  const p = PRICES[model];
  return (
    (usage.input_tokens * p.input +
      usage.output_tokens * p.output +
      (usage.cache_read_input_tokens ?? 0) * p.cacheRead +
      (usage.cache_creation_input_tokens ?? 0) * p.cacheWrite) /
    PER
  );
}

// Upper bound for a spend reservation: no cache discount, and input is priced as a cache write
// (the most expensive way the API can bill input), with the full max_tokens of output.
export function worstCaseUsd(model: ModelId, estInputTokens: number, maxTokens: number): number {
  // Haiku 5.5 bills prompts over 100,000 tokens at 5x, which PRICES does not model: refuse rather than under-reserve.
  if (model === 'claude-haiku-5-5' && estInputTokens > HAIKU_LONG_PROMPT_TOKENS) {
    throw new Error(`worstCaseUsd: Haiku prompt over ${HAIKU_LONG_PROMPT_TOKENS} tokens is not priced`);
  }
  const p = PRICES[model];
  return (estInputTokens * Math.max(p.input, p.cacheWrite) + maxTokens * p.output) / PER;
}

// Deliberately pessimistic (English text is closer to 4 chars per token).
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3);
}
