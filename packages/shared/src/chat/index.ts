// Server entry (`@portfolio/shared/chat`): the model config, prompt and request builder. Kept out of the main entry so the
// browser bundle (apps/web imports `@portfolio/shared`) never pulls them in. Runtime-neutral (Node and Deno).
export { MODEL_CONFIG } from '../generated/model.ts';
export type { Effort, ModelConfig, Provider } from '../model.ts';
export { PROVIDERS } from '../model.ts';
export { CHAT_CONFIG } from './config.ts';
export type { ChatConfig } from './config.ts';
export { buildMessagesRequest, handoffTool, orderDocs, systemPrompt } from './prompt.ts';
export { evalFingerprint, fingerprintInput } from './fingerprint.ts';
export { isDocIndex, translateStream } from './stream.ts';
export type { StreamResult } from './stream.ts';
export { ANTHROPIC_WIRE, anthropicMapper, anthropicProvider } from './providers/anthropic.ts';
export { openaiProvider } from './providers/openai.ts';
export { openrouterCostUsd, openrouterProvider } from './providers/openrouter.ts';
// the eval judge calls these providers too: same privacy fields, same reading of usage
export { PROVIDER_OPTIONS, mayBeMaxPrice, usageFromTotals, wireBody, withBody } from './providers/markerAdapter.ts';
export type { MarkerProviderName } from './providers/markerAdapter.ts';
export { watchedFetch } from './providers/modelCall.ts';
export type { ModelFactory } from './providers/modelCall.ts';
export type { ChatProvider, ProviderPart, TurnInput } from './providers/types.ts';
export { runChatTurn } from './run.ts';
export type { RunChatTurnArgs, TurnResult } from './run.ts';

// Runtime-neutral pieces the Edge Function needs next to the chat core. They are re-exported here because the main entry
// (`@portfolio/shared`) also exports the corpus parser (npm `yaml`, extensionless imports) and is for the browser/Node tools;
// the function's import map maps only this entry.
export { LIMITS } from '../limits.ts';
export { log } from '../log.ts';
export type { LogEvent, LogFields } from '../log.ts';
export { redactPii } from '../redact.ts';
export { costUsd, estimateTokens, worstCaseUsd } from '../pricing.ts';
export type { Prices, Usage } from '../pricing.ts';
export { CARD_NOTICES, ChatEventClientSchema, ChatEventSchema, HANDOFF_REASONS, SERVER_NOTICES } from './types.ts';
export type { ChatEvent, HandoffReason, ServerNotice, StoredTurn } from './types.ts';
export type { CorpusDoc } from '../corpus/schema.ts';
export { isDocType } from '../corpus/schema.ts';
