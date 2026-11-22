// The hand-off tool call as every adapter reads it. Runtime-neutral.
import { HANDOFF_REASONS } from '../types.ts';
import type { HandoffReason } from '../types.ts';

export const HANDOFF_TOOL_NAME = 'offer_handoff';
// partial tool-input JSON buffer cap; the real input is `{"reason":"not_in_corpus"}`
export const MAX_TOOL_JSON = 2048;

/** The reason in a whole tool input, or null: too long, not JSON, or not one of the model's reasons. */
export function handoffReason(json: string): HandoffReason | null {
  if (json.length > MAX_TOOL_JSON) return null;
  let input: unknown;
  try {
    input = JSON.parse(json);
  } catch {
    return null; // empty or truncated JSON
  }
  const reason = typeof input === 'object' && input !== null ? (input as { reason?: unknown }).reason : undefined;
  return HANDOFF_REASONS.find((r) => r === reason) ?? null;
}
