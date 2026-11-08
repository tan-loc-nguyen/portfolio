export const VERSION = '0.0.0';

export * from './corpus/schema';
export { CorpusParseError, parseMarkdownDoc } from './corpus/parse';
export { CARD_NOTICES, ChatEventClientSchema, ChatEventSchema, HANDOFF_REASONS, SERVER_NOTICES } from './chat/types';
export type { ChatEvent, HandoffReason, ServerNotice, StoredTurn } from './chat/types';
export { PRICES, costUsd, worstCaseUsd, estimateTokens } from './pricing';
export type { ModelId, Usage } from './pricing';
export { LIMITS } from './limits';
export { log } from './log';
export type { LogEvent, LogFields } from './log';
export { redactPii } from './redact';
export { PROMPT_PLACEHOLDERS, fillTemplate, placeholderProblems, placeholdersOf } from './template';
export { firstName, ownerName } from './owner';
export { TECH_ICONS, techIconId } from './icons';
