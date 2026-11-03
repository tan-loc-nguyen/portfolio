import { describe, expect, it } from 'vitest';
import { CARD_NOTICES, ChatEventClientSchema, ChatEventSchema, HANDOFF_REASONS, SERVER_NOTICES } from './types';
import type { ChatEvent, ServerNotice } from './types';

const valid: ChatEvent[] = [
  { type: 'text', text: 'Hello' },
  { type: 'text', text: '' },
  { type: 'citation', n: 1, slug: 'project-x', anchor: 'overview', citedText: 'built it' },
  { type: 'citation', n: 2, slug: 'profile', anchor: null, citedText: '' },
  { type: 'handoff', reason: 'not_in_corpus' },
  { type: 'handoff', reason: 'judgement' },
  { type: 'handoff', reason: 'contact_request' },
  { type: 'handoff', reason: 'safety_net' },
  { type: 'notice', kind: 'nudge' },
  { type: 'done', complete: true, retryable: false, visitorMessages: 6 },
];

describe('ChatEventSchema', () => {
  it.each(valid.map((e) => [JSON.stringify(e), e] as const))('accepts %s', (_label, event) => {
    expect(ChatEventSchema.parse(event)).toEqual(event);
  });

  it('accepts every server notice kind', () => {
    for (const kind of SERVER_NOTICES) {
      expect(ChatEventSchema.safeParse({ type: 'notice', kind }).success).toBe(true);
    }
    expect(SERVER_NOTICES).toHaveLength(9);
  });

  it('accepts every handoff reason', () => {
    for (const reason of [...HANDOFF_REASONS, 'safety_net']) {
      expect(ChatEventSchema.safeParse({ type: 'handoff', reason }).success).toBe(true);
    }
  });

  it.each([
    [{ type: 'notice', kind: 'nope' }],
    [{ type: 'notice' }],
    [{ type: 'handoff', reason: 'nope' }],
    [{ type: 'handoff' }],
    [{ type: 'text' }],
    [{ type: 'text', text: 5 }],
    [{ type: 'unknown' }],
    [{}],
    [null],
    ['text'],
    [{ type: 'citation', n: 1, slug: 's', citedText: 'x' }], // anchor missing (must be explicit null)
    [{ type: 'citation', n: 0, slug: 's', anchor: null, citedText: 'x' }], // numbering starts at 1
    [{ type: 'citation', n: 1.5, slug: 's', anchor: null, citedText: 'x' }],
    [{ type: 'citation', n: '1', slug: 's', anchor: null, citedText: 'x' }],
    [{ type: 'done', complete: true, retryable: false }],
    [{ type: 'done', complete: 'yes', retryable: false, visitorMessages: 1 }],
    [{ type: 'done', complete: true, retryable: false, visitorMessages: -1 }],
    [{ type: 'text', text: 'hi', extra: true }], // strict: unknown keys are a contract bug
  ])('rejects %j', (bad) => {
    expect(ChatEventSchema.safeParse(bad).success).toBe(false);
  });

  it('survives a JSON round trip', () => {
    for (const e of valid) expect(ChatEventSchema.parse(JSON.parse(JSON.stringify(e)))).toEqual(e);
  });
});

describe('CARD_NOTICES', () => {
  it('is exactly the notices that render as cards', () => {
    expect([...CARD_NOTICES]).toEqual(['nudge', 'session_limit', 'spend_cap', 'unavailable', 'not_ready']);
  });

  it('only contains valid server notices', () => {
    const all: readonly ServerNotice[] = SERVER_NOTICES;
    for (const k of CARD_NOTICES) expect(all).toContain(k);
  });
});

describe('ChatEventClientSchema', () => {
  it('strips unknown keys but keeps the same validation otherwise', () => {
    expect(ChatEventClientSchema.parse({ type: 'done', complete: true, retryable: false, visitorMessages: 1, extra: 1 })).toEqual({ type: 'done', complete: true, retryable: false, visitorMessages: 1 });
    expect(ChatEventClientSchema.safeParse({ type: 'text', text: 5 }).success).toBe(false);
    expect(ChatEventClientSchema.safeParse({ type: 'mystery' }).success).toBe(false);
  });
});
