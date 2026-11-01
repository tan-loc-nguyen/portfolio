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
  it('is a button styled like a prompt, the three profile chips and the expectation line, with the owner substituted', () => {
    expect(out).toContain("ask anything about Alex&#x27;s work");
    expect(out).toMatch(/<button[^>]*data-chat-opener="ask"/);
    for (const q of profile.example_questions) expect(out).toContain(q);
    expect(out.match(/px-chip/g)).toHaveLength(3);
    expect(out).toContain('Answers come only from Alex&#x27;s resume and project notes, with sources.');
    expect(out).not.toContain('Tan'); // the owner comes from the profile
  });
  it('starts in the idle state (the dashed "chat is open" state is the same markup, shown by data-open)', () => {
    expect(out).toContain('data-open="false"');
    expect(out).toContain('chat is open in the panel');
    expect(out).toContain('go to chat');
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

describe('without a chat endpoint (VITE_FUNCTIONS_URL unset at build time): honest degradation', () => {
  const out = html(false);
  it('has no ask button, no chips, nothing that opens a chat; it says so', () => {
    expect(out).not.toContain('data-chat-opener');
    expect(out).not.toContain('px-chip');
    expect(out).not.toContain('ask-prompt');
    expect(out).toContain('not switched on');
  });
  it('shows the contact card: mailto, copy email, LinkedIn', () => {
    expect(out).toContain('href="mailto:alex@example.com?subject=Question%20from%20your%20portfolio"');
    expect(out).toContain('copy email');
    expect(out).toContain('LinkedIn');
    expect(out).toContain('alex@example.com');
  });
  it('the nav drops the ask button too', () => {
    const header = (on: boolean) => renderToStaticMarkup(createElement(Header, { name: 'Alex Example', items: [{ href: '#contact', label: 'contact' }], chatEnabled: on }));
    expect(header(true)).toContain('data-chat-opener="nav"');
    expect(header(false)).not.toContain('data-chat-opener');
  });
});

describe('chatEnabled', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is on only for a non-empty endpoint', () => {
    expect(chatEnabled('https://x.example/functions/v1/chat?forceFunctionRegion=eu-west-2')).toBe(true);
    expect(chatEnabled('')).toBe(false);
  });
  it('without an argument it follows the build env (stubbed here, so the result does not depend on the machine)', () => {
    vi.stubEnv('VITE_FUNCTIONS_URL', '');
    expect(chatEnabled()).toBe(false);
    expect(chatEnabled(undefined)).toBe(false);
    vi.stubEnv('VITE_FUNCTIONS_URL', 'https://x.example/functions/v1');
    expect(chatEnabled()).toBe(true);
  });
});
