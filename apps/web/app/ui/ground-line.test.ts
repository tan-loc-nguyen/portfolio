import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ExperienceFm, ProfileFm, ProjectFm, SkillsFm } from '../content/types';
import { Contact } from '../sections/Contact';
import { Experience } from '../sections/Experience';
import { Footer } from '../sections/Footer';
import { Projects } from '../sections/Projects';
import { Skills } from '../sections/Skills';
import { SlimeButton } from '../game/entry/SlimeButton';
import { GroundLine } from './ground-line';

// D33: the dashed section dividers are REAL elements (not a CSS pseudo-element), marked as platforms, so the game finds them by its generic
// rule (app/game/visibleThings.ts) and removing one removes its platform with no game-code change.

const render = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const LINE = /<div(?=[^>]*aria-hidden="true")(?=[^>]*data-platform="divider")(?=[^>]*class="[^"]*\bground-line\b)[^>]*><\/div>/g;

describe('<GroundLine />', () => {
  it('is an aria-hidden, empty element marked data-platform', () => {
    const out = render(createElement(GroundLine));
    expect(out).toMatch(LINE);
    expect(out).toMatch(/><\/div>$/); // nothing inside
  });
  it('takes a class for placement (the ask section puts it at the bottom edge)', () => {
    expect(render(createElement(GroundLine, { className: 'x' }))).toMatch(/class="ground-line x"/);
  });
});

describe('every section that has a divider uses it, as its first child', () => {
  const profile = { type: 'profile', title: 'Alex Example', name: 'Alex Example', tagline: 'Engineer.', email: 'alex@example.com', links: { github: 'https://example.com/g', linkedin: 'https://example.com/l' }, example_questions: ['a', 'b', 'c'] } satisfies ProfileFm;
  const experience = [{ type: 'experience', title: 'Acme', company: 'Acme', role: 'Engineer', start: '2023-01', end: null, anchor: 'experience-acme', summary: 'Did things.' }] as unknown as ExperienceFm[];
  const skills = { type: 'skills', groups: [{ name: 'Languages', items: ['TypeScript'] }] } as unknown as SkillsFm;
  const projects = [{ type: 'project', title: 'Wishlists', anchor: 'project-wishlists', summary: 'A service.', tech: ['Node.js'], url: null, repo: null }] as unknown as ProjectFm[];
  const first = (html: string) => html.replace(/^<(section|footer)[^>]*>/, '').slice(0, 120);

  it.each([
    ['experience', render(createElement(Experience, { items: experience }))],
    ['skills', render(createElement(Skills, { skills }))],
    ['projects', render(createElement(Projects, { items: projects }))],
    ['contact', render(createElement(Contact, { profile }))],
    ['footer', render(createElement(Footer, { name: 'Alex Example', year: 2026 }))],
  ])('%s', (_name, html) => {
    expect(first(html)).toMatch(/^<div[^>]*aria-hidden="true"[^>]*data-platform="divider"/);
    expect(html.match(LINE)).toHaveLength(1);
  });

  it('the ask section\'s ground row (with the idle slime) has one too', () => {
    const html = render(createElement(SlimeButton));
    expect(html).toMatch(/class="ask-ground"><div[^>]*data-platform="divider"/);
    expect(html.match(LINE)).toHaveLength(1);
  });
});

describe('the CSS pseudo-element dividers are gone', () => {
  it('app.css and slime.css draw the line on .ground-line, never on ::before / ::after of a section', () => {
    const app = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
    const slime = readFileSync(new URL('../game/entry/slime.css', import.meta.url), 'utf8');
    expect(app).not.toMatch(/\.ground-top::before/);
    expect(slime).not.toMatch(/\.ask-ground::after/);
    expect(app).toMatch(/\.ground-line\s*{[^}]*repeating-linear-gradient/);
  });
});
