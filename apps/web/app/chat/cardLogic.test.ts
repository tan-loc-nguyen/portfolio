import { CARD_NOTICES, SERVER_NOTICES } from '@portfolio/shared';
import { describe, expect, it } from 'vitest';
import { shouldShowCard } from './cardLogic';

const base = { handoff: false, nudge: false, status: 'idle', lastNotice: null } as const;

describe('shouldShowCard (D16: when the hand-off card is on screen)', () => {
  it('is off for a plain answered conversation', () => {
    expect(shouldShowCard(base)).toBe(false);
  });
  it('is on after a handoff event, whatever the reason (sticky flag)', () => {
    expect(shouldShowCard({ ...base, handoff: true })).toBe(true);
  });
  it('is on after the nudge (the 6th message)', () => {
    expect(shouldShowCard({ ...base, nudge: true })).toBe(true);
  });
  it('is on when the chat is closed (session_limit, spend_cap)', () => {
    expect(shouldShowCard({ ...base, status: 'closed' })).toBe(true);
  });
  it('is on for every CARD_NOTICES notice and for rate_limited (contact line)', () => {
    for (const n of CARD_NOTICES) expect(shouldShowCard({ ...base, lastNotice: n }), n).toBe(true);
    expect(shouldShowCard({ ...base, lastNotice: 'rate_limited' })).toBe(true);
  });
  it('is off for the inline-only notices busy, too_long, empty', () => {
    for (const n of ['busy', 'too_long', 'empty'] as const) expect(shouldShowCard({ ...base, lastNotice: n }), n).toBe(false);
  });
  it('every server notice is decided (a new notice kind must be a conscious choice)', () => {
    for (const n of SERVER_NOTICES) expect(typeof shouldShowCard({ ...base, lastNotice: n })).toBe('boolean');
  });
  it('is one boolean: a handoff event AND an unavailable notice in one turn still mean ONE card', () => {
    expect(shouldShowCard({ ...base, handoff: true, lastNotice: 'unavailable' })).toBe(true);
  });
});
