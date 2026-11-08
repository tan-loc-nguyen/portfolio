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
