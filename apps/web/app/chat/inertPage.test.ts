import { describe, expect, it } from 'vitest';
import { inertSiblings } from './inertPage';

const el = (tagName: string, inert = false) => {
  const attrs = new Set<string>(inert ? ['inert'] : []);
  return { tagName, attrs, setAttribute: (n: string) => void attrs.add(n), removeAttribute: (n: string) => void attrs.delete(n), hasAttribute: (n: string) => attrs.has(n) };
};

describe('inertSiblings', () => {
  it('makes the other page content inert, not the panel itself and not scripts, and undoes exactly that', () => {
    const header = el('HEADER');
    const main = el('MAIN');
    const panel = el('ASIDE');
    const script = el('SCRIPT');
    const already = el('DIV', true);
    const undo = inertSiblings({ children: [header, main, panel, script, already] }, panel);
    expect([header, main].every((e) => e.attrs.has('inert'))).toBe(true);
    expect(panel.attrs.has('inert')).toBe(false);
    expect(script.attrs.has('inert')).toBe(false);
    undo();
    expect([header, main].some((e) => e.attrs.has('inert'))).toBe(false);
    expect(already.attrs.has('inert')).toBe(true); // it was inert before us: left alone
  });
});
