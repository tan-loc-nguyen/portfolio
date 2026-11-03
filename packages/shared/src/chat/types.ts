import { z } from 'zod';

// Single source of truth: the zod schema below defines ChatEvent; the notice and handoff lists are
// const tuples so the type and the runtime check cannot drift.
export const SERVER_NOTICES = [
  'nudge',
  'session_limit',
  'spend_cap',
  'rate_limited',
  'too_long',
  'empty',
  'busy',
  'unavailable',
  'not_ready',
] as const;
export type ServerNotice = (typeof SERVER_NOTICES)[number];

export const HANDOFF_REASONS = ['not_in_corpus', 'judgement', 'contact_request'] as const;
export type HandoffReason = (typeof HANDOFF_REASONS)[number];

// Notices the panel renders as a card (the rest are short inline messages).
export const CARD_NOTICES: readonly ServerNotice[] = ['nudge', 'session_limit', 'spend_cap', 'unavailable', 'not_ready'];

// Strict objects: an unknown key on the wire is a contract bug, not something to silently drop.
export const ChatEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: z.string() }),
  z.strictObject({
    type: z.literal('citation'),
    n: z.number().int().nonnegative(),
    slug: z.string(),
    anchor: z.string().nullable(),
    citedText: z.string(),
  }),
  z.strictObject({ type: z.literal('handoff'), reason: z.enum([...HANDOFF_REASONS, 'safety_net']) }),
  z.strictObject({ type: z.literal('notice'), kind: z.enum(SERVER_NOTICES) }),
  z.strictObject({
    type: z.literal('done'),
    complete: z.boolean(),
    retryable: z.boolean(),
    visitorMessages: z.number().int().nonnegative(),
  }),
]);
export type ChatEvent = z.infer<typeof ChatEventSchema>;

// The browser's copy: extra keys are dropped, so a server one deploy ahead does not break an older bundle.
const [textEvent, citationEvent, handoffEvent, noticeEvent, doneEvent] = ChatEventSchema.options;
export const ChatEventClientSchema = z.discriminatedUnion('type', [textEvent.strip(), citationEvent.strip(), handoffEvent.strip(), noticeEvent.strip(), doneEvent.strip()]);

// Anthropic content blocks exactly as the API returned them (replayed verbatim into the next request).
export type StoredTurn = { role: 'user' | 'assistant'; content: unknown };
