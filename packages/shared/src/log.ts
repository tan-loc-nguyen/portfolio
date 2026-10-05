import type { ServerNotice } from './chat/types';

export type LogEvent =
  | 'chat.admitted'
  | 'chat.rejected'
  | 'chat.model_error'
  | 'chat.db_error'
  | 'chat.client_abort'
  | 'chat.done';

export type LogFields = {
  sessionId?: string;
  versionId?: string;
  notice?: ServerNotice;
  step?: string;
  kind?: string;
  complete?: boolean;
  costUsd?: number;
  ms?: number;
  ttftMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
};

// Allowlist (D32): never visitor text, IPs or IP hashes.
const ALLOWED: ReadonlySet<string> = new Set([
  'sessionId',
  'versionId',
  'notice',
  'step',
  'kind',
  'complete',
  'costUsd',
  'ms',
  'ttftMs',
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
]);

// Runtime-neutral (Node and Deno): read NODE_ENV defensively, no node: imports.
function isTest(): boolean {
  try {
    const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
    return proc?.env?.NODE_ENV === 'test';
  } catch {
    return false;
  }
}

export function log(event: LogEvent, fields: LogFields): void {
  const entry: Record<string, unknown> = { event };
  for (const [key, value] of Object.entries(fields)) {
    if (ALLOWED.has(key)) {
      entry[key] = value;
    } else if (isTest()) {
      throw new Error(`log: field "${key}" is not allowed`);
    }
  }
  console.log(JSON.stringify(entry));
}
