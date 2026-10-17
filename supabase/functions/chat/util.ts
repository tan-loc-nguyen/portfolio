// Small helpers shared by handler.ts, spend.ts and turn.ts. Runtime-neutral.

/**
 * A log `kind` for a caught error: its class name when that is a plain identifier, else `unknown`. Never the message (it
 * could echo the visitor's text, a connection string or an IP), never the stack.
 */
export function errorKind(err: unknown): string {
  const name = typeof err === 'object' && err !== null ? (err as { name?: unknown }).name : undefined;
  return typeof name === 'string' && /^[\w.:-]{1,64}$/.test(name) ? name : 'unknown';
}
