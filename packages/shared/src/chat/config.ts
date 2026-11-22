import { MODEL_CONFIG } from '../generated/model.ts';
import { LIMITS } from '../limits.ts';
import type { ModelConfig } from '../model.ts';

export type ChatConfig = ModelConfig['chat'] & { maxTokens: number };

// The model is chosen in content/assistant/model.yaml (D32): changing it is a code change.
export const CHAT_CONFIG: ChatConfig = { ...MODEL_CONFIG.chat, maxTokens: LIMITS.maxTokens };
