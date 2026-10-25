import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import FACTS from './fun-facts.json';

describe('fun-facts.json (D25: random fun facts that are NOT about the owner; the owner reviews them before launch)', () => {
  it('is an array of strings with at least 25 entries', () => {
    expect(Array.isArray(FACTS)).toBe(true);
    expect(FACTS.length).toBeGreaterThanOrEqual(25);
    for (const f of FACTS) expect(typeof f).toBe('string');
  });
  it('has no duplicates (also ignoring case and surrounding spaces)', () => {
    expect(new Set(FACTS.map((f) => f.trim().toLowerCase())).size).toBe(FACTS.length);
  });
  it('every fact is one short line: 20 to 109 characters, no newlines, no angle brackets, trimmed, ends with a full stop', () => {
    for (const f of FACTS) {
      expect(f.length, f).toBeGreaterThanOrEqual(20);
      expect(f.length, f).toBeLessThan(110);
      expect(f, f).not.toMatch(/[\r\n\t<>]/);
      expect(f, f).toBe(f.trim());
      expect(f, f).toMatch(/\.$/);
    }
  });
  it('contains nothing about the owner or the site, and no hedged "studies show" claims', () => {
    for (const f of FACTS) expect(f, f).not.toMatch(/\b(Tan|Nguyen|portfolio|studies show|scientists say|some say)\b/i);
  });
  it('every fact has a source line (same order) in the companion file, which no module imports', () => {
    const sources = readFileSync(new URL('./fun-facts.sources.md', import.meta.url), 'utf8');
    const lines = sources.split('\n').filter((l) => /^\d+\. /.test(l));
    expect(lines).toHaveLength(FACTS.length);
    lines.forEach((l, i) => {
      expect(l.startsWith(`${i + 1}. `)).toBe(true);
      expect(l, `fact ${i + 1} needs a URL`).toMatch(/https:\/\//);
    });
  });
});
