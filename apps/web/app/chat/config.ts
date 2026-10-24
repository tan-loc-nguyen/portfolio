/**
 * The public chat endpoint (D12, D28), read at build time. Unset = the chat is not wired up: the page hides every chat
 * entry point and shows the contact card instead (decision log, Task 8.2). Never a secret: only VITE_ variables
 * reach the browser.
 */
export const CHAT_ENDPOINT: string | undefined = import.meta.env.VITE_CHAT_ENDPOINT || undefined;

export const chatEnabled = (endpoint: string | undefined = CHAT_ENDPOINT): boolean => Boolean(endpoint);
