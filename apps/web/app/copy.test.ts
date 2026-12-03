import { LIMITS } from '@portfolio/shared';
import { describe, expect, it } from 'vitest';
import { UI, askCopy, contactLine, footerLine, handoffCopy, headerAskLabel, noticeTexts, sourceLabel, sourceQuoteLabel } from './copy';

// The text is content/assistant/ui-copy.yaml; these check how it is filled, with the strings the page shipped with.
describe('ui copy (generated from content/assistant/ui-copy.yaml)', () => {
  it('fills the owner name, the year and the full name', () => {
    expect(headerAskLabel('Alex')).toBe("Ask Alex's assistant");
    expect(contactLine('Alex')).toBe('Email is the quickest way to reach Alex.');
    expect(UI.site.sayHello).toBe('Say hi?');
    expect(UI.site.copied).toBe('copied');
    expect(footerLine('Alex Example', 2026)).toBe('© 2026 Alex Example. All rights reserved.');
  });

  it('the experience details strings', () => {
    expect(UI.experience).toEqual({ seeDetails: 'see details', closeLabel: 'Close details' });
  });

  it('the ask section strings', () => {
    expect(askCopy('Alex')).toEqual({
      headingChat: "Ask about Alex's work",
      headingContact: 'Contact Alex',
      noChat: 'The chat assistant is not switched on for this site. The quickest way to reach Alex is by email.',
      cta: 'ask',
      goToChat: 'go to chat',
    });
  });

  it('the hand-off card strings', () => {
    expect(handoffCopy('Alex')).toEqual({
      lead: 'Reach Alex directly',
      email: 'Email',
      linkedin: 'LinkedIn',
      copied: 'Email address copied.',
      copyFailed: 'Could not copy automatically. The address is selected: press Ctrl+C (Cmd+C on a Mac).',
    });
  });

  it('the accessible labels of the sources', () => {
    expect(sourceLabel(2, 'experience-acme')).toBe('Source 2: experience-acme');
    expect(sourceQuoteLabel(2, 'experience-acme')).toBe('Source 2, experience-acme: ');
    expect(UI.chat.youAsked).toBe('You asked: ');
    expect(UI.chat.assistantSaid).toBe('Assistant: ');
  });

  it('the notices carry the real message limit and every owner placeholder is filled', () => {
    const texts = noticeTexts('Alex');
    expect(texts.too_long).toContain(String(LIMITS.maxMessageChars));
    for (const [key, text] of Object.entries(texts)) expect(text, key).not.toMatch(/\{\{|\}\}/);
  });
});
