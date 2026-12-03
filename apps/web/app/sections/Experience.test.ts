import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ExperienceFm } from '../content/types';
import { Experience } from './Experience';

const job: ExperienceFm = {
  type: 'experience',
  title: 'Acme',
  company: 'Acme',
  role: 'Engineer',
  start: '2023-01',
  end: null,
  anchor: 'experience-acme',
  summary: 'Built things.',
};
const render = (item: ExperienceFm) => renderToStaticMarkup(createElement(Experience, { items: [item] }));

describe('Experience location', () => {
  it('renders the location as its own muted line right after the date range', () => {
    const out = render({ ...job, location: 'Sydney, Australia' });
    expect(out).toMatch(/<p class="m-0">Jan 2023 – present<\/p><p class="m-0">Sydney, Australia<\/p>/);
  });
  it('renders nothing for an entry without a location', () => {
    const out = render(job);
    expect(out).toContain('Jan 2023 – present</p></div>');
    expect(out.match(/<p class="m-0">/g)).toHaveLength(1);
  });
});

describe('Experience details', () => {
  const withAchievements: ExperienceFm = { ...job, achievements: ['Cut latency by half.', 'Mentored one engineer.'] };

  it('a job with achievements gets one button over the entry, announced as "see details"', () => {
    const out = render(withAchievements);
    expect(out.match(/<button /g)).toHaveLength(1);
    expect(out).toMatch(/<button type="button"[^>]*aria-label="Acme: see details"[^>]*><\/button>/);
  });

  it('the name stays plain heading text and the button is not a game platform, so the game level is unchanged', () => {
    const out = render(withAchievements);
    expect(out).toMatch(/<h3[^>]*>Acme<\/h3>/);
    expect(out).toMatch(/<button[^>]*data-no-platform=""/);
  });

  it('a job with achievements shows the "› see details" cue, hidden from screen readers (the button already says it)', () => {
    const out = render(withAchievements);
    expect(out).toMatch(/<p[^>]*data-experience-cue=""[^>]*aria-hidden="true"[^>]*>› see details<\/p>|<p[^>]*aria-hidden="true"[^>]*data-experience-cue=""[^>]*>› see details<\/p>/);
  });

  it('a job without achievements stays plain: no button, no cue', () => {
    const out = render(job);
    expect(out).not.toContain('<button');
    expect(out).not.toContain('data-experience-cue');
    expect(out).toMatch(/<h3[^>]*>Acme<\/h3>/);
  });

  it('keeps the anchor id on the article, so chat citations still scroll to the job', () => {
    expect(render(withAchievements)).toContain('<article id="experience-acme"');
  });

  it('renders no achievement text on the page itself: it lives in the pop-up', () => {
    expect(render(withAchievements)).not.toContain('Cut latency by half.');
  });
});
