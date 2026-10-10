export const VERSION = '0.0.0';

export * from './corpus/schema';
export { CorpusParseError, parseMarkdownDoc } from './corpus/parse';
export { CARD_NOTICES, ChatEventSchema, HANDOFF_REASONS, SERVER_NOTICES } from './chat/types';
export type { ChatEvent, HandoffReason, ServerNotice, StoredTurn } from './chat/types';
export { CHAT_CONFIG, CHAT_MODEL } from './chat/config';
export type { ChatConfig } from './chat/config';
export { HANDOFF_TOOL, SYSTEM_PROMPT, buildMessagesRequest, orderDocs } from './chat/prompt';
export { PRICES, costUsd, worstCaseUsd, estimateTokens } from './pricing';
export type { ModelId, Usage } from './pricing';
export { LIMITS } from './limits';
export { log } from './log';
export type { LogEvent, LogFields } from './log';
export { redactPii } from './redact';
