import { CARD_NOTICES, SERVER_NOTICES } from '@portfolio/shared';
import { describe, expect, it } from 'vitest';
import { cardKindFor, noticeShowsCard } from './cardLogic';

// D16: which events / notices put a hand-off card on THEIR turn (the reducer creates it, chatReducer.cards.test.ts
// checks the turn binding).
describe('noticeShowsCard', () => {
  it('is on for every CARD_NOTICES notice and for rate_limited (the contact line)', () => {
    for (const n of CARD_NOTICES) expect(noticeShowsCard(n), n).toBe(true);
    expect(noticeShowsCard('rate_limited')).toBe(true);
  });
  it('is off for the inline-only notices busy, too_long, empty', () => {
    for (const n of ['busy', 'too_long', 'empty'] as const) expect(noticeShowsCard(n), n).toBe(false);
  });
  it('every server notice is decided (a new notice kind must be a conscious choice)', () => {
    for (const n of SERVER_NOTICES) expect(typeof noticeShowsCard(n), n).toBe('boolean');
  });
});

describe('cardKindFor', () => {
  it('handoff events and card notices map to a kind, others to null', () => {
    expect(cardKindFor({ type: 'handoff', reason: 'not_in_corpus' })).toBe('handoff');
    expect(cardKindFor({ type: 'notice', kind: 'nudge' })).toBe('nudge');
    expect(cardKindFor({ type: 'notice', kind: 'unavailable' })).toBe('notice');
    expect(cardKindFor({ type: 'notice', kind: 'busy' })).toBeNull();
    expect(cardKindFor({ type: 'text', text: 'x' })).toBeNull();
  });
});
