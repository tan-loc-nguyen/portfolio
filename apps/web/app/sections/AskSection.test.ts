import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatEnabled } from '../chat/config';
import type { ProfileFm } from '../content/types';
import { AskSection } from './AskSection';
import { Header } from './Header';

const profile: ProfileFm = {
  type: 'profile',
  title: 'Alex Example',
  name: 'Alex Example',
  tagline: 'Full-stack engineer.',
  email: 'alex@example.com',
  links: { github: 'https://example.com/github', linkedin: 'https://example.com/linkedin' },
  example_questions: ['What did Alex build?', 'Which stack?', 'Where is Alex less experienced?'],
};
const html = (chatOn: boolean) => renderToStaticMarkup(createElement(AskSection, { profile, chatEnabled: chatOn }));

describe('AskSection (prerendered: no JavaScript needed to see it)', () => {
  const out = html(true);
  it('is a button styled like a prompt, the profile chips and the expectation line, with the owner substituted', () => {
    expect(out).toContain("ask anything about Alex&#x27;s work");
    expect(out).toMatch(/<button[^>]*data-chat-opener="ask"/);
    for (const q of profile.example_questions) expect(out).toContain(q);
    expect(out.match(/px-chip/g)).toHaveLength(3);
    expect(out).toContain('Answers come only from Alex&#x27;s resume and project notes, with sources.');
    expect(out).not.toContain('Tan'); // the owner comes from the profile
  });
  it('renders 1 or 2 chips without empty slots', () => {
    for (const n of [1, 2]) {
      const few = renderToStaticMarkup(createElement(AskSection, { profile: { ...profile, example_questions: profile.example_questions.slice(0, n) }, chatEnabled: true }));
      expect(few.match(/px-chip/g)).toHaveLength(n);
      expect(few.match(/<li/g)).toHaveLength(n);
    }
  });
  it('starts in the idle state; the "go to chat" control and the open row are in the same markup, shown by data-open', () => {
    expect(out).toContain('data-open="false"');
    expect(out).toMatch(/<p class="ask-open-line" style="--chars:\d+">[\s\S]*chat is open in the panel<\/p>/);
  });
  it('has two real buttons: the idle bar (opener "ask") and "go to chat" (opener "go", the arrow is decoration inside its tag)', () => {
    expect(out.match(/data-chat-opener="ask"/g)).toHaveLength(1);
    expect(out.match(/data-chat-opener="go"/g)).toHaveLength(1);
    expect(out).toMatch(/<button[^>]*data-chat-opener="go"[^>]*class="ask-go"[^>]*>go to chat<span class="ask-go-arrow" aria-hidden="true">→<\/span><\/button>/);
    expect(out).not.toContain('px-btn');
    expect(out).not.toContain('ask-arrow');
  });
  it('sets --chars from the length of the typed line ("> " included)', () => {
    const n = Number(/--chars:(\d+)/.exec(out)![1]);
    expect(n).toBe('> chat is open in the panel'.length);
  });
  it('has no real text input in the page (D9: exactly one input, in the panel)', () => {
    expect(out).not.toMatch(/<(input|textarea)\b/);
  });
  it('is a labelled region', () => {
    expect(out).toContain('aria-labelledby="ask-title"');
    expect(out).toContain('id="ask-title"');
  });
});

describe('the idle slime (Task 9.4, D6)', () => {
  it('stands on the ground line of the ask section, with the chat on and with it off', () => {
    for (const on of [true, false]) {
      const out = html(on);
      expect(out).toMatch(/<button[^>]*aria-label="Start the slime game \(keyboard required\)"/);
      expect(out).toContain('psst, click me');
      expect(out).toMatch(/class="ask-ground">[\s\S]*<\/button><\/div><\/section>$/); // the last thing in the section: its bottom edge is the ground line
    }
  });
});

describe('without a chat endpoint (no functions base at build time): honest degradation', () => {
  const out = html(false);
  it('has no ask button, no chips, nothing that opens a chat; it says so', () => {
    expect(out).not.toContain('data-chat-opener');
    expect(out).not.toContain('px-chip');
    expect(out).not.toContain('ask-prompt');
    expect(out).toContain('not switched on');
  });
  it('shows the contact card: the "Say hello?" button, LinkedIn, and the Email mailto link', () => {
    expect(out).toContain('href="mailto:alex@example.com?subject=Question%20from%20your%20portfolio"');
    expect(out.indexOf('Say hello?')).toBeLessThan(out.indexOf('Reach Alex directly')); // the button, then the lead under it, then the links
    expect(out.indexOf('Reach Alex directly')).toBeLessThan(out.indexOf('LinkedIn'));
    expect(out).toContain('LinkedIn');
    expect(out).not.toContain('copy email');
    expect(out).not.toContain('Email Alex');
  });
  it('the nav drops the ask button too', () => {
    const header = (on: boolean) => renderToStaticMarkup(createElement(Header, { name: 'Alex Example', items: [{ href: '#contact', label: 'contact' }], chatEnabled: on }));
    expect(header(true)).toContain('data-chat-opener="nav"');
    expect(header(false)).not.toContain('data-chat-opener');
  });
});

describe('chatEnabled', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is on only for a non-empty endpoint', () => {
    expect(chatEnabled('https://x.example/functions/v1/chat')).toBe(true);
    expect(chatEnabled('')).toBe(false);
  });
  it('without an argument it follows the build env (stubbed here, so the result does not depend on the machine)', () => {
    vi.stubGlobal('__FUNCTIONS_URL__', '');
    expect(chatEnabled()).toBe(false);
    expect(chatEnabled(undefined)).toBe(false);
    vi.stubGlobal('__FUNCTIONS_URL__', 'https://x.example/functions/v1');
    expect(chatEnabled()).toBe(true);
  });
});
