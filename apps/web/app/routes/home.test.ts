import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { loadSiteContent } from '../content/load.server';
import type { SiteContent } from '../content/types';
import Home, { meta } from './home';

type Props = Parameters<typeof Home>[0];
const render = (content: SiteContent, siteUrl: string | null = null) =>
  renderToStaticMarkup(createElement(Home, { loaderData: { content, siteUrl, year: 2026 } } as unknown as Props));

// No database and no data/personal here: the fallback page is built from the committed example profile.
const fallback = (): Promise<SiteContent> =>
  loadSiteContent('active', { warn: () => undefined, env: {} as NodeJS.ProcessEnv, personalDir: '/nonexistent/data/personal/corpus' });

const fallbackContent = await fallback();

describe('Home with the fallback content (D29): hero and contact only', () => {
  const html = render(fallbackContent);
  it('renders the name, the links and the contact section', () => {
    expect(html).toContain('Alex Example');
    expect(html).toContain('href="mailto:alex@example.com"');
    expect(html).toContain('id="top"');
    expect(html).toContain('id="contact"');
  });
  it('leaves out the empty sections and their nav links, and says so honestly', () => {
    for (const id of ['experience', 'skills', 'projects']) {
      expect(html).not.toContain(`id="${id}"`);
      expect(html).not.toContain(`href="#${id}"`);
    }
    expect(html).toContain('href="#contact"');
    expect(html).toContain('The full profile is not published yet.');
  });
  it('still has exactly one h1, a skip link, and the landmarks', () => {
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
    expect(html).toContain('Skip to content');
    for (const tag of ['<header', '<main', '<footer', '<nav aria-label="Page sections"']) expect(html).toContain(tag);
  });
});

describe('Home with the example corpus', () => {
  it('renders every section and every item anchor, newest experience first', async () => {
    const html = render(await loadSiteContent('example', { warn: () => undefined, env: {} as NodeJS.ProcessEnv }));
    for (const id of ['top', 'experience', 'skills', 'projects', 'contact', 'experience-acme', 'experience-globex', 'project-wishlists'])
      expect(html).toContain(`id="${id}"`);
    expect(html.indexOf('experience-acme')).toBeLessThan(html.indexOf('experience-globex'));
    expect(html).toContain('Jan 2023 – present');
    expect(html).not.toContain('The full profile is not published yet.');
  });
});

describe('meta()', () => {
  const run = (loaderData: Parameters<typeof meta>[0]['loaderData']) =>
    (meta as unknown as (a: { loaderData: typeof loaderData }) => Record<string, string>[])({ loaderData });
  const content = fallbackContent;

  it('has title, description, Open Graph and Twitter tags', () => {
    const tags = run({ content, siteUrl: null, year: 2026 });
    const get = (key: string, value: string) => tags.find((t) => t[key] === value);
    expect(tags.find((t) => 'title' in t)?.['title']).toContain('Alex Example');
    expect(get('name', 'description')?.['content']).toBeTruthy();
    for (const p of ['og:title', 'og:description', 'og:type']) expect(get('property', p)?.['content']).toBeTruthy();
    expect(get('name', 'twitter:card')?.['content']).toBe('summary');
  });
  it('adds og:url only when the site URL is known', () => {
    expect(run({ content, siteUrl: null, year: 2026 }).some((t) => t['property'] === 'og:url')).toBe(false);
    expect(run({ content, siteUrl: 'https://tan.dev', year: 2026 }).find((t) => t['property'] === 'og:url')?.['content']).toBe('https://tan.dev');
  });
  it('adds the share image and the large card only when the site URL is known (previews need an absolute URL)', () => {
    const isImage = (t: Record<string, string>) => /^(og|twitter):image/.test(t['property'] ?? t['name'] ?? '');
    expect(run({ content, siteUrl: null, year: 2026 }).some(isImage)).toBe(false);

    const tags = run({ content, siteUrl: 'https://tan.dev', year: 2026 });
    const get = (name: string) => tags.find((t) => (t['property'] ?? t['name']) === name)?.['content'];
    expect(get('og:image')).toBe('https://tan.dev/og.png');
    expect(get('og:image:type')).toBe('image/png');
    expect(get('og:image:alt')).toContain('Alex Example');
    expect(get('twitter:card')).toBe('summary_large_image');
    expect(get('twitter:image')).toBe('https://tan.dev/og.png');
    expect(get('twitter:image:alt')).toBe(get('og:image:alt'));
  });
  it('declares the real size of public/og.png', () => {
    const png = readFileSync(fileURLToPath(new URL('../../public/og.png', import.meta.url)));
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    const tags = run({ content, siteUrl: 'https://tan.dev', year: 2026 });
    const get = (name: string) => tags.find((t) => t['property'] === name)?.['content'];
    expect(get('og:image:width')).toBe(String(png.readUInt32BE(16)));
    expect(get('og:image:height')).toBe(String(png.readUInt32BE(20)));
  });
});
