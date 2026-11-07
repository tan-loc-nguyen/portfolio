import { LIMITS, SERVER_NOTICES } from '@portfolio/shared';
import { describe, expect, it } from 'vitest';
import { RETRY_HINT, noticeCopy } from './notices';

describe('noticeCopy: a message for EVERY ServerNotice (D2 third person, D16)', () => {
  it('covers every notice the server can send, with real text', () => {
    for (const kind of SERVER_NOTICES) {
      const c = noticeCopy(kind, 'Tan');
      expect(c.text.length, kind).toBeGreaterThan(10);
      expect(typeof c.contact, kind).toBe('boolean');
    }
  });
  it('uses the owner name and never speaks as the owner (no first person)', () => {
    for (const kind of SERVER_NOTICES) {
      const t = noticeCopy(kind, 'Alex').text;
      expect(t, kind).not.toContain('Tan');
      expect(t, kind).not.toMatch(/\b(I|my|me)\b/);
    }
  });
  it('the required strings', () => {
    expect(noticeCopy('busy', 'Tan').text).toBe('Still answering your last question…');
    expect(noticeCopy('session_limit', 'Tan').text).toMatch(/^This chat has reached its limit/);
    expect(noticeCopy('spend_cap', 'Tan').text).toMatch(/^The chat has paused for now/);
    expect(noticeCopy('nudge', 'Tan').text).toContain('Tan');
  });
  it('mentions contacting the owner exactly where the chat cannot help (contact line)', () => {
    const contact = SERVER_NOTICES.filter((k) => noticeCopy(k, 'Tan').contact);
    expect(contact.sort()).toEqual(['nudge', 'not_ready', 'rate_limited', 'session_limit', 'spend_cap', 'unavailable'].sort());
    for (const k of contact) expect(noticeCopy(k, 'Tan').text, k).toMatch(/Tan/);
  });
  it('too_long states the real limit', () => {
    expect(noticeCopy('too_long', 'Tan').text).toContain(String(LIMITS.maxMessageChars));
  });
  it('the retry hint says a retry uses one of the visitor messages (the server counts failed turns)', () => {
    expect(RETRY_HINT).toMatch(/counts as one of your messages/i);
  });
});
