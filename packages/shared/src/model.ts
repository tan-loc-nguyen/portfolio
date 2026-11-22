// The shape of content/assistant/model.yaml; `content:build` validates it and writes it to generated/model.ts.
import type { Prices } from './pricing.ts';

export const PROVIDERS = ['anthropic', 'openai', 'openrouter'] as const;
export type Provider = (typeof PROVIDERS)[number];
export const EFFORTS = ['low', 'medium', 'high'] as const;
export type Effort = (typeof EFFORTS)[number];

type ModelEntry = { provider: Provider; model: string; prices: Prices };
export type ModelConfig = {
  /** `effort` is for anthropic only. */
  chat: ModelEntry & { effort?: Effort };
  judge: ModelEntry;
};
