import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Icon } from './Icon';
import { CUSTOM_ICONS, ICON_NAMES, LIB_ICONS } from './icons.config';
import { buildSprite, configProblems, fileReader, lintCustomIcon, pathProblems } from './sprite';

const WEB = fileURLToPath(new URL('../../../', import.meta.url));
const CUSTOM_DIR = fileURLToPath(new URL('./custom/', import.meta.url));
const html = (el: React.ReactElement) => renderToStaticMarkup(el);

describe('Icon', () => {
  it('is decorative by default: hidden from assistive tech, no name, not focusable', () => {
    const out = html(h(Icon, { name: 'github' }));
    expect(out).toContain('aria-hidden="true"');
    expect(out).toContain('focusable="false"');
    expect(out).not.toMatch(/role=|aria-label/);
  });
  it('with a label it is an image with that name and no aria-hidden', () => {
    const out = html(h(Icon, { name: 'mail', label: 'Email' }));
    expect(out).toContain('role="img"');
    expect(out).toContain('aria-label="Email"');
    expect(out).not.toContain('aria-hidden');
  });
  it('points at the sprite by name and draws in currentColor with crisp edges', () => {
    const out = html(h(Icon, { name: 'file-text' }));
    expect(out).toContain('<use href="/icons.svg#file-text">');
    expect(out).toContain('fill="currentColor"');
    expect(out).toContain('shape-rendering="crispEdges"');
  });
  it('reserves its box: 24px by default, the given size otherwise, never shrinking in a flex row', () => {
    expect(html(h(Icon, { name: 'github' }))).toMatch(/width="24" height="24"/);
    expect(html(h(Icon, { name: 'github', size: 16 }))).toMatch(/width="16" height="16"/);
    expect(html(h(Icon, { name: 'github', className: 'x' }))).toContain('class="inline-block flex-none x"');
  });
});

describe('icon config', () => {
  it('is valid and every name is both listed and a sprite symbol', () => {
    expect(configProblems({ lib: LIB_ICONS, custom: CUSTOM_ICONS })).toEqual([]);
    const sprite = readFileSync(`${WEB}public/icons.svg`, 'utf8');
    for (const name of ICON_NAMES) expect(sprite, name).toContain(`<symbol id="${name}" `);
  });
  it('rejects a duplicate, in one list or across both', () => {
    expect(configProblems({ lib: ['mail', 'mail'], custom: [] })).toEqual(['icon "mail" is listed twice']);
    expect(configProblems({ lib: ['mail'], custom: ['mail'] })).toEqual(['icon "mail" is listed twice']);
  });
  it('rejects a name that cannot be an id', () => {
    expect(configProblems({ lib: ['Mail'], custom: [] })).toHaveLength(1);
  });
  it('fails the sprite build for an unknown name, naming it', () => {
    expect(() => buildSprite({ lib: ['no-such-icon'], custom: [] }, fileReader(WEB))).toThrow(/lib icon "no-such-icon": file not found/);
    expect(() => buildSprite({ lib: [], custom: ['nope'] }, () => undefined)).toThrow(/custom icon "nope": file not found/);
  });
  it('fails the sprite build for a custom icon that breaks the lint', () => {
    const svg = '<svg viewBox="0 0 16 16"><path d="M0 0h1z"/></svg>';
    expect(() => buildSprite({ lib: [], custom: ['x'] }, () => svg)).toThrow(/custom icon "x": viewBox/);
  });
});

describe('sprite', () => {
  it('is up to date with the sources (the drift check: `pnpm icons` fixes it)', () => {
    const fresh = buildSprite({ lib: LIB_ICONS, custom: CUSTOM_ICONS }, fileReader(WEB));
    expect(readFileSync(`${WEB}public/icons.svg`, 'utf8')).toBe(fresh);
  });
  it('sets no colour, stroke or style on any symbol, so every icon follows the text colour (also in forced-colors mode)', () => {
    const sprite = readFileSync(`${WEB}public/icons.svg`, 'utf8');
    expect(sprite).not.toMatch(/\b(fill|stroke|style|color|transform|opacity)=/);
  });
  it('credits pixelarticons and lists the custom icons', () => {
    const svg = '<svg viewBox="0 0 24 24"><path d="M1 1h2v2H1z"/></svg>';
    const out = buildSprite({ lib: ['mail'], custom: ['dot'] }, (source) => (source === 'lib' ? readFileSync(`${WEB}node_modules/pixelarticons/svg/mail.svg`, 'utf8') : svg));
    expect(out).toMatch(/<!-- Pixel icons from pixelarticons \(c\) Gerrit Halfmann, MIT.*Custom icons.*: dot\./);
    expect(out).toContain('<symbol id="dot" viewBox="0 0 24 24"><path d="M1 1h2v2H1z"/></symbol>');
  });
});

describe('custom icon lint', () => {
  const svg = (d: string, attrs = '', root = 'viewBox="0 0 24 24" fill="currentColor"') => `<svg xmlns="http://www.w3.org/2000/svg" ${root}><path ${attrs} d="${d}"/></svg>`;
  const OK = 'M2 2h4v2H2zM8 8H4V6h4z';

  it('every file in custom/ passes', () => {
    const files = (existsSync(CUSTOM_DIR) ? readdirSync(CUSTOM_DIR) : []).filter((f) => f.endsWith('.svg'));
    expect(files.map((f) => f.replace('.svg', '')).sort()).toEqual([...CUSTOM_ICONS].sort());
    for (const f of files) expect(lintCustomIcon(readFileSync(CUSTOM_DIR + f, 'utf8')), f).toEqual([]);
  });
  it('accepts a rectilinear integer path, with or without a fill attribute', () => {
    expect(lintCustomIcon(svg(OK))).toEqual([]);
    expect(lintCustomIcon(svg(OK, '', 'viewBox="0 0 24 24"'))).toEqual([]);
    expect(lintCustomIcon(svg(OK, 'fill="currentColor"'))).toEqual([]);
  });
  it('requires the 24x24 viewBox', () => {
    expect(lintCustomIcon(svg(OK, '', 'viewBox="0 0 16 16"'))[0]).toMatch(/viewBox must be exactly "0 0 24 24"/);
    expect(lintCustomIcon(svg(OK, '', 'width="16"'))[0]).toMatch(/viewBox/);
  });
  it('requires exactly one path and nothing else drawn', () => {
    expect(lintCustomIcon('<svg viewBox="0 0 24 24"></svg>')).toContain('exactly one <path> is required (found 0)');
    expect(lintCustomIcon('<svg viewBox="0 0 24 24"><path d="M1 1h1v1H1z"/><path d="M3 3h1v1H3z"/></svg>')).toContain('exactly one <path> is required (found 2)');
    expect(lintCustomIcon('<svg viewBox="0 0 24 24"><rect width="1" height="1"/><path d="M1 1h1v1H1z"/></svg>')[0]).toMatch(/only <svg> and one <path>/);
    expect(lintCustomIcon('<svg viewBox="0 0 24 24"><g><path d="M1 1h1v1H1z"/></g></svg>')[0]).toMatch(/<g/);
  });
  it('allows only M m H h V v Z z', () => {
    for (const d of ['M0 0L4 4z', 'M0 0l4 4z', 'M0 0C1 1 2 2 3 3z', 'M0 0Q1 1 2 2z', 'M0 0A1 1 0 0 0 2 2z', 'M0 0S1 1 2 2z', 'M0 0T1 1z']) {
      expect(lintCustomIcon(svg(d)).join(), d).toMatch(/is not allowed/);
    }
  });
  it('allows no diagonal (a move needs one axis)', () => {
    expect(lintCustomIcon(svg('M0 0 4 4z')).join()).toMatch(/more numbers than it takes/);
  });
  it('allows integers only', () => {
    expect(lintCustomIcon(svg('M0.5 0h2v2H0z')).join()).toMatch(/not an integer/);
    expect(lintCustomIcon(svg('M0 0h2.5v2H0z')).join()).toMatch(/not an integer/);
  });
  it('keeps every coordinate within 0..24 and allows odd values', () => {
    expect(lintCustomIcon(svg('M0 0h25v2H0z')).join()).toMatch(/outside 0\.\.24/);
    expect(lintCustomIcon(svg('M1 1h-2v2H1z')).join()).toMatch(/outside 0\.\.24/);
    expect(lintCustomIcon(svg('M-1 0h2v2H0z')).join()).toMatch(/outside 0\.\.24/);
    expect(lintCustomIcon(svg('M0 0h24v24H0z'))).toEqual([]);
    expect(lintCustomIcon(svg('M3 5h1v3H3zM7 9h5v1H7z'))).toEqual([]);
  });
  it('starts with an absolute M', () => {
    expect(lintCustomIcon(svg('m1 1h2v2H1z')).join()).toMatch(/absolute M/);
  });
  it('allows no hard-coded colour, stroke, transform or style', () => {
    expect(lintCustomIcon(svg(OK, 'fill="black"')).join()).toMatch(/fill must be currentColor or none/);
    expect(lintCustomIcon(svg(OK, 'fill="none"'))).toEqual([]);
    expect(lintCustomIcon(svg(OK, 'fill="red"')).join()).toMatch(/fill must be currentColor/);
    expect(lintCustomIcon(svg(OK, '', 'viewBox="0 0 24 24" fill="blue"')).join()).toMatch(/fill must be currentColor/);
    expect(lintCustomIcon(svg(OK, 'stroke="currentColor"')).join()).toMatch(/must not have stroke/);
    expect(lintCustomIcon(svg(OK, 'stroke-width="1"')).join()).toMatch(/must not have stroke-width/);
    expect(lintCustomIcon(svg(OK, 'transform="scale(2)"')).join()).toMatch(/must not have transform/);
    expect(lintCustomIcon(svg(OK, 'style="fill:red"')).join()).toMatch(/must not have style/);
    expect(lintCustomIcon(svg(OK, '', 'viewBox="0 0 24 24" transform="scale(2)"')).join()).toMatch(/must not have transform/);
  });
  it('pathProblems tracks relative moves across subpaths', () => {
    expect(pathProblems('M2 2h4v2H2zm4 4h2v2H6z', 24)).toEqual([]);
    expect(pathProblems('M2 2h4zm22 0h4z', 24).join()).toMatch(/outside/);
  });
});
