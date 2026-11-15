import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Header } from './Header';

const items = [{ href: '#experience', label: 'Experience' }];
const brand = (name: string): string => {
  const out = renderToStaticMarkup(createElement(Header, { name, items }));
  const match = /<span class="site-brand[^"]*">([\s\S]*?)<\/span><\/span>/.exec(out);
  return (match?.[1] ?? '').replace(/<[^>]+>/g, '').replace(/&gt;/g, '>').trim();
};

describe('Header brand', () => {
  it('shows the first name in lower case, not a dotted handle', () => {
    expect(brand('Alex Example')).toBe('> alex');
  });

  it('uses only the first word of a long name', () => {
    expect(brand('Tan Loc Nguyen')).toBe('> tan');
  });

  it('never renders the dotted form', () => {
    const out = renderToStaticMarkup(createElement(Header, { name: 'Alex Example', items }));
    expect(out).not.toContain('alex.example');
  });
});
