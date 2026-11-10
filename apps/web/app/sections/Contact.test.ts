import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProfileFm } from '../content/types';
import { Contact } from './Contact';

const profile: ProfileFm = {
  type: 'profile',
  title: 'Alex Example',
  name: 'Alex Example',
  tagline: 'Full-stack engineer.',
  email: 'alex@example.com',
  links: { github: 'https://example.com/github', linkedin: 'https://example.com/linkedin' },
  example_questions: ['a', 'b', 'c'],
};
const out = renderToStaticMarkup(createElement(Contact, { profile }));

describe('Contact, idle (what the prerendered page and a crawler see)', () => {
  it('has one primary "Say hello?" button with the mail icon, and no glyph or cursor', () => {
    const btn = /<button data-slot="button" type="button" class="([^"]*)">([\s\S]*?)<\/button>/.exec(out);
    expect(btn).not.toBeNull();
    expect(btn![1]).toContain('px-btn-primary');
    expect(btn![2]).toMatch(/^<svg[^>]*aria-hidden="true"[\s\S]*?<use href="\/icons\.svg#mail"[\s\S]*?<\/svg><span class="say-label"[^>]*>Say hello\?<\/span>$/);
    expect(out).not.toContain('class="cursor"');
    expect(out).not.toContain('copied');
  });
  it('shows the address nowhere except in the mailto href (the no-JS fallback)', () => {
    expect(out.match(/alex@example\.com/g)).toHaveLength(1);
    expect(out).toContain('href="mailto:alex@example.com"');
  });
  it('the links are GitHub, LinkedIn and Email, in that order, and not Resume', () => {
    const links = [...out.matchAll(/<a [^>]*>([\s\S]*?)<\/a>/g)].map((m) => m[1]!.replace(/<svg[\s\S]*?<\/svg>/g, ''));
    expect(links).toEqual(['GitHub', 'LinkedIn', 'Email']);
    expect(out).not.toContain('resume');
  });
  it('each link leads with its pixel icon, decorative and inside the same <a>', () => {
    const icons = [...out.matchAll(/<a [^>]*>(<svg[^>]*aria-hidden="true"[\s\S]*?<use href="\/icons\.svg#([a-z0-9-]+)"[\s\S]*?<\/svg>)/g)].map((m) => m[2]);
    expect(icons).toEqual(['github', 'linkedin-2', 'mail']);
  });
  it('the order is the button, then the sentence, then the links', () => {
    const at = (needle: string) => out.indexOf(needle);
    expect(at('Say hello?')).toBeGreaterThan(-1);
    expect(at('Say hello?')).toBeLessThan(at('Email is the quickest way'));
    expect(at('Email is the quickest way')).toBeLessThan(at('>GitHub<'));
    expect(out).not.toContain('say-bubble');
  });
  it('has an empty polite live region and no failure note', () => {
    expect(out).toMatch(/<p role="status" class="sr-only"><\/p>/);
    expect(out).not.toContain('say-note');
  });
});
