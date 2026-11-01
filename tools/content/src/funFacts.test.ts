import { describe, expect, it } from 'vitest';
import { FunFactsSchema } from './funFacts.ts';
import { readFunFacts, funFactsSourceProblems } from './files.ts';
import { LAYOUT } from './layout.ts';

const many = (n: number, make = (i: number) => `Fact number ${i} is a short plain sentence.`) => Array.from({ length: n }, (_, i) => make(i));
const problems = (v: unknown) => {
  const r = FunFactsSchema.safeParse(v);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe('fun-facts.json (D25: random fun facts that are NOT about the owner; the owner reviews them before launch)', () => {
  it('the committed file is valid and each fact has a source line with a URL, in order', () => {
    const facts = readFunFacts(LAYOUT);
    expect(facts.ok).toBe(true);
    if (facts.ok) expect(funFactsSourceProblems(LAYOUT, facts.value.length)).toEqual([]);
  });

  it('needs at least 25 facts, without duplicates (ignoring case and spaces)', () => {
    expect(problems(many(24)).join()).toContain('at least 25');
    expect(problems(many(25))).toEqual([]);
    expect(problems([...many(24), 'FACT NUMBER 0 IS A SHORT PLAIN SENTENCE.']).join()).toContain('duplicate');
  });

  it('every fact is one short trimmed line, 20 to 109 characters, ending with a full stop', () => {
    for (const bad of ['Too short.', 'x'.repeat(110) + '.', ' Leading space makes this fail.', 'No full stop at the end of it', 'Has a\nnewline in the middle of it.', 'Has <b>markup</b> inside this sentence.']) {
      expect(problems([bad, ...many(25)]), bad).not.toEqual([]);
    }
  });

  it('is not about the site, and has no hedged "studies show" claims', () => {
    expect(problems([...many(25), 'Studies show that a plain fact is better than one.'])).not.toEqual([]);
    expect(problems([...many(25), 'This portfolio site has a small hidden game in it.'])).not.toEqual([]);
  });
});
