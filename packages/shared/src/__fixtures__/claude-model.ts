// The model config every test sees (vitest.fixture-model.ts), whatever content/assistant/model.yaml says. Claude pins rest on it.
import type { ModelConfig } from '../model.ts';

export const MODEL_CONFIG: ModelConfig = {
  chat: { provider: 'anthropic', model: 'claude-sonnet-5-5', prices: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }, effort: 'low' },
  judge: { provider: 'anthropic', model: 'claude-opus-5-5', prices: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } },
};
