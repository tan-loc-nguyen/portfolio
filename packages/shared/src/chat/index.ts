// Server entry (`@portfolio/shared/chat`): the chat model, prompt and request builder. Kept out of the main entry so the
// browser bundle (apps/web imports `@portfolio/shared`) never pulls them in. Runtime-neutral (Node and Deno).
export { CHAT_CONFIG, CHAT_MODEL } from './config.ts';
export type { ChatConfig } from './config.ts';
export { HANDOFF_TOOL, SYSTEM_PROMPT, buildMessagesRequest, orderDocs } from './prompt.ts';
export { readCitation, translateStream } from './stream.ts';
export type { StreamResult } from './stream.ts';
export { runChatTurn } from './run.ts';
export type { RunChatTurnArgs, TurnResult } from './run.ts';
