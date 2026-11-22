export type Usage = {
  input_tokens: number; // uncached input only (the API reports cache tokens separately)
  output_tokens: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
};

/** USD per 1M tokens, from content/assistant/model.yaml. */
export type Prices = { input: number; output: number; cacheRead: number; cacheWrite: number };

const PER = 1_000_000;

export function costUsd(prices: Prices, usage: Usage): number {
  return (
    (usage.input_tokens * prices.input +
      usage.output_tokens * prices.output +
      (usage.cache_read_input_tokens ?? 0) * prices.cacheRead +
      (usage.cache_creation_input_tokens ?? 0) * prices.cacheWrite) /
    PER
  );
}

// Upper bound for a spend reservation: all input at the dearest input price, plus the full max_tokens of output.
export function worstCaseUsd(prices: Prices, estInputTokens: number, maxTokens: number): number {
  return (estInputTokens * Math.max(prices.input, prices.cacheRead, prices.cacheWrite) + maxTokens * prices.output) / PER;
}

// Deliberately pessimistic (English text is closer to 4 chars per token).
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3);
}
