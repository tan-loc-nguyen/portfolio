import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProfileFm } from '../content/types';
import { Button } from '../ui/button';
import { TextLink } from './ExternalLink';
import { Hero } from './Hero';

const html = (el: React.ReactElement) => renderToStaticMarkup(el);

describe('TextLink', () => {
  it('without an icon is the plain underlined link, unchanged', () => {
    const out = html(h(TextLink, { href: '/x', children: 'Text' }));
    expect(out).toBe('<a href="/x" class="font-bold text-fg-strong underline decoration-2 underline-offset-4 hover:bg-fg-strong hover:text-bg">Text</a>');
  });
  it('with an icon is ONE <a>: the decorative icon first, then the text, underline as the unit border, same hover', () => {
    const out = html(h(TextLink, { href: '/x', icon: 'github', children: 'GitHub' }));
    expect(out.match(/<a /g)).toHaveLength(1);
    expect(out).toMatch(/^<a [^>]*><svg [^>]*aria-hidden="true"[^>]*><use href="\/icons\.svg#github"><\/use><\/svg>GitHub<\/a>$/);
    expect(out).toContain('inline-flex items-center gap-2 border-b-2 border-current');
    expect(out).not.toContain('underline');
    expect(out).toContain('hover:bg-fg-strong hover:text-bg');
    expect(out).toContain('before:-top-2 before:-bottom-2.5');
  });
  it('the icon is the 24px default and the gap is the 8px step', () => {
    const out = html(h(TextLink, { href: '/x', icon: 'mail', children: 'Email' }));
    expect(out).toContain('width="24" height="24"');
    expect(out).toContain(' gap-2 ');
  });
  it('external opens in a new tab and keeps noopener noreferrer, with the same name', () => {
    const out = html(h(TextLink, { href: 'https://x.example', external: true, icon: 'github', children: 'GitHub' }));
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).not.toMatch(/sr-only|new tab/);
  });
  it('a link that is not external has neither target nor rel', () => {
    const out = html(h(TextLink, { href: 'mailto:a@example.com', icon: 'mail', children: 'Email' }));
    expect(out).not.toContain('target=');
    expect(out).not.toContain('rel=');
  });
});

describe('Button with an icon', () => {
  it('puts the decorative 24px icon before the label inside the one element', () => {
    const out = html(h(Button, { icon: 'mail' }, 'Email'));
    expect(out).toMatch(/^<button [^>]*><svg width="24" height="24"[^>]*aria-hidden="true"[^>]*><use href="\/icons\.svg#mail"><\/use><\/svg>Email<\/button>$/);
  });
  it('also as a link button', () => {
    expect(html(h(Button, { href: '/x', icon: 'file-text' }, 'Resume'))).toMatch(/^<a [^>]*><svg [\s\S]*#file-text[\s\S]*<\/svg>Resume<\/a>$/);
  });
  it('without an icon renders exactly the label', () => {
    expect(html(h(Button, null, 'Ask'))).toMatch(/^<button [^>]*>Ask<\/button>$/);
  });
});

describe('Hero links', () => {
  const profile: ProfileFm = {
    type: 'profile',
    title: 'Alex Example',
    name: 'Alex Example',
    tagline: 'Full-stack engineer.',
    email: 'alex@example.com',
    links: { github: 'https://example.com/github', linkedin: 'https://example.com/linkedin' },
    example_questions: ['a', 'b', 'c'],
  };
  const out = html(h(Hero, { profile, isEmpty: false }));
  it('GitHub, LinkedIn and Email each have their icon', () => {
    const links = [...out.matchAll(/<a [^>]*>([\s\S]*?)<\/a>/g)].map((m) => m[1]!);
    expect(links.map((l) => /#([a-z0-9-]+)"/.exec(l)?.[1])).toEqual(['github', 'linkedin-2', 'mail']);
    expect(links.map((l) => l.replace(/<svg[\s\S]*?<\/svg>/, '').replace(/<[^>]+>/g, ''))).toEqual(['GitHub', 'LinkedIn', 'Email']);
  });
});
