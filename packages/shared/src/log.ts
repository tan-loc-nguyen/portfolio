import type { ServerNotice } from './chat/types.ts';

export type LogEvent =
  | 'chat.admitted'
  | 'chat.rejected'
  | 'chat.model_error'
  | 'chat.db_error'
  | 'chat.client_abort'
  | 'chat.done'
  | 'chat.shutdown'
  | 'chat.startup_error';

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

// Allowlist (D32): never visitor text, IPs or IP hashes. A Record keeps this in step with LogFields.
const ALLOWED_FIELDS: Record<keyof LogFields, true> = {
  sessionId: true,
  versionId: true,
  notice: true,
  step: true,
  kind: true,
  complete: true,
  costUsd: true,
  ms: true,
  ttftMs: true,
  inputTokens: true,
  outputTokens: true,
  cacheReadTokens: true,
  cacheWriteTokens: true,
};
const ALLOWED: ReadonlySet<string> = new Set(Object.keys(ALLOWED_FIELDS));

// Strings must look like identifiers (uuids, step names, notice kinds), so free text
// (visitor messages, error messages, emails) cannot be logged by accident.
const IDENTIFIER = /^[\w.:-]{1,64}$/;

function isLoggable(value: unknown): boolean {
  if (typeof value === 'string') return IDENTIFIER.test(value);
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'boolean';
}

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
    if (value === undefined) continue;
    if (ALLOWED.has(key) && isLoggable(value)) {
      entry[key] = value;
    } else if (isTest()) {
      throw new Error(`log: field "${key}" is not allowed or its value is not a plain identifier, number or boolean`);
    }
  }
  console.log(JSON.stringify(entry));
}
