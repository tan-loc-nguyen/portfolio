// Server entry (`@portfolio/shared/chat`): the chat model, prompt and request builder. Kept out of the main entry so the
// browser bundle (apps/web imports `@portfolio/shared`) never pulls them in. Runtime-neutral (Node and Deno).
export { CHAT_CONFIG, CHAT_MODEL } from './config';
export type { ChatConfig } from './config';
export { HANDOFF_TOOL, SYSTEM_PROMPT, buildMessagesRequest, orderDocs } from './prompt';
export { translateStream } from './stream';
export type { StreamResult } from './stream';
