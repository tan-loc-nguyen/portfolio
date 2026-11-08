import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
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
