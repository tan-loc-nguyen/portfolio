import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TECH_ICONS } from '@portfolio/shared';
import { ICON_NAMES } from '../ui/icons/icons.config';
import { ChipList } from './ChipList';

describe('ChipList', () => {
  const out = renderToStaticMarkup(createElement(ChipList, { items: ['TypeScript', 'SQL'], label: 'Languages' }));

  it('stays a plain list of li with the stepped tag corners and no 1px CSS border', () => {
    expect(out.match(/<li class="px-corners px-tag [^"]*">/g)).toHaveLength(2);
    expect(out).not.toMatch(/border/);
  });
  it('has nothing to press: no button, link or tab stop', () => {
    expect(out).not.toMatch(/<button|<a |tabindex|role=/);
  });
});

describe('ChipList with icons (Skills)', () => {
  const out = renderToStaticMarkup(createElement(ChipList, { items: ['TypeScript', 'sql', 'PYTHON', 'WebSocket'], label: 'Languages', icons: true }));
  const lis = [...out.matchAll(/<li class="([^"]*)">([\s\S]*?)<\/li>/g)].map((m) => ({ cls: m[1]!, inner: m[2]! }));

  it('puts the 24px decorative icon inside the same box, left of the text', () => {
    expect(lis[0]!.cls).toBe('px-corners px-tag text-sm text-fg-strong px-tag-icon');
    expect(lis[0]!.inner).toMatch(/^<svg width="24" height="24"[^>]*aria-hidden="true"[^>]*><use href="\/icons\.svg#typescript"><\/use><\/svg>TypeScript$/);
    expect(lis[1]!.inner).toContain('#database');
    expect(lis[2]!.inner).toContain('#python');
  });
  it('gives every tag of a group with icons the same tall box; the text-only one just has no icon', () => {
    expect(lis[3]).toEqual({ cls: 'px-corners px-tag text-sm text-fg-strong px-tag-icon', inner: 'WebSocket' });
  });
  it('a group with no icon at all (APIs and protocols) renders exactly as before', () => {
    const plain = renderToStaticMarkup(createElement(ChipList, { items: ['REST APIs', 'WebSocket', 'SSE'], label: 'APIs', icons: true }));
    expect(plain).toBe(renderToStaticMarkup(createElement(ChipList, { items: ['REST APIs', 'WebSocket', 'SSE'], label: 'APIs' })));
    expect(plain).not.toMatch(/<svg|px-tag-icon/);
  });
  it('is still nothing to press', () => {
    expect(out).not.toMatch(/<button|<a |tabindex|role=/);
  });
  it('shows no icon unless asked (the project tech tags)', () => {
    const tech = renderToStaticMarkup(createElement(ChipList, { items: ['TypeScript'], label: 'x' }));
    expect(tech).not.toMatch(/<svg|px-tag-icon/);
  });
  it('every registered icon id is a real sprite icon', () => {
    for (const id of Object.values(TECH_ICONS)) expect(ICON_NAMES as readonly string[], id).toContain(id);
  });
});
