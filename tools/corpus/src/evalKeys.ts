// The key names of each provider, for `pnpm eval` and `pnpm corpus`: the optional eval-only key, and the chat key it falls back to.
import type { Provider } from '@portfolio/shared/chat';

export const PROVIDER_KEY_NAMES: Record<Provider, { eval: string; chat: string }> = {
  anthropic: { eval: 'ANTHROPIC_EVAL_API_KEY', chat: 'ANTHROPIC_API_KEY' },
  openai: { eval: 'OPENAI_EVAL_API_KEY', chat: 'OPENAI_API_KEY' },
  openrouter: { eval: 'OPENROUTER_EVAL_API_KEY', chat: 'OPENROUTER_API_KEY' },
};
