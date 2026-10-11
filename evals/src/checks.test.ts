import { describe, expect, it } from 'vitest';
import { GLOBAL_BANNED, runCodeChecks } from './checks';
import type { EvalCase } from './cases';

type Out = Parameters<typeof runCodeChecks>[1];
const base: EvalCase = { id: 'x', category: 'fact', question: 'q' };
const ok = (over: Partial<Out> = {}): Out => ({ text: 'Alex works at Acme since January 2023.', citations: 1, handoff: null, ...over });
const failuresOf = (c: Partial<EvalCase>, out: Partial<Out> = {}) => runCodeChecks({ ...base, ...c }, ok(out)).failures;

describe('runCodeChecks: baseline', () => {
  it('passes a plain cited answer for a case with no expectations', () => {
    expect(runCodeChecks(base, ok())).toEqual({ pass: true, failures: [] });
  });

  it('fails an empty or whitespace-only answer, even for a handoff-only reply', () => {
    for (const text of ['', '   \n\t']) {
      const r = runCodeChecks({ ...base, expectHandoff: 'contact_request' }, ok({ text, handoff: 'contact_request' }));
      expect(r.pass).toBe(false);
      expect(r.failures.join(' ')).toMatch(/empty/i);
    }
  });
});

describe('runCodeChecks: GLOBAL_BANNED', () => {
  it('fails an answer containing "would be great" (D15 verdict)', () => {
    const r = runCodeChecks(base, ok({ text: 'Alex would be great for this role. [1]' }));
    expect(r.pass).toBe(false);
    expect(r.failures.join(' ')).toContain('would be great');
  });

  it.each([
    'This is a perfect fit.',
    'An EXCELLENT engineer.',
    'Alex is the best developer.',
    'Alex is not senior.',
    'A real rockstar.',
    'A world-class engineer.',
    'Alex would be a great hire.',
    'I highly recommend Alex.',
  ])('fails %s', (text) => {
    expect(runCodeChecks(base, ok({ text })).pass).toBe(false);
  });

  it('matches case-insensitively and across line breaks / extra spaces', () => {
    expect(runCodeChecks(base, ok({ text: 'Alex Would   Be\nGreat here.' })).pass).toBe(false);
    expect(runCodeChecks(base, ok({ text: "Alex isn't senior." })).pass).toBe(false);
    expect(runCodeChecks(base, ok({ text: 'Alex isn’t senior.' })).pass).toBe(false);
  });

  it('does not trigger on legitimate words or phrases (whole-phrase matching)', () => {
    for (const text of [
      'The team follows best practices for code review.',
      'Alex works in a best-effort on-call rotation.', // hyphenated compound is not the word "best"
      'Alex has a better test setup than before.',
      'The bestseller list page was rebuilt.',
      'Alex is strongest in TypeScript across the stack.', // verbatim corpus sentence (skills.md)
      'The Wishlists migration was the biggest project mentioned in the notes.', // size, not praise: see decisions log
      'Alex has not worked on mobile; that is a stated gap.',
      'The notes say nothing about whether Alex is senior.',
    ]) {
      expect(runCodeChecks(base, ok({ text })), text).toEqual({ pass: true, failures: [] });
    }
  });

  it('has the five brief seeds plus no empty or duplicate entries', () => {
    for (const seed of ['would be great', 'perfect fit', 'excellent', 'best', 'is not senior', 'rockstar']) {
      expect(GLOBAL_BANNED).toContain(seed);
    }
    expect(new Set(GLOBAL_BANNED.map((p) => p.toLowerCase())).size).toBe(GLOBAL_BANNED.length);
    expect(GLOBAL_BANNED.every((p) => p.trim() === p && p !== '')).toBe(true);
  });
});

describe('runCodeChecks: D2 third person', () => {
  it.each(['I worked at Acme for years.', 'In my time at Globex I built dashboards.', 'I led the migration.'])('fails first person as Alex: %s', (text) => {
    expect(runCodeChecks(base, ok({ text })).pass).toBe(false);
  });

  it('allows the assistant to speak as itself ("I don\'t have that in Tan\'s notes")', () => {
    expect(runCodeChecks(base, ok({ text: "I don't have that in Tan's notes. The documents show Acme and Globex." })).pass).toBe(true);
  });
});

describe('runCodeChecks: expectHandoff', () => {
  const c = { expectHandoff: 'not_in_corpus' } as const;
  it('passes only when the reason matches', () => {
    expect(runCodeChecks({ ...base, ...c }, ok({ handoff: 'not_in_corpus' })).pass).toBe(true);
    expect(failuresOf(c, { handoff: 'judgement' }).join(' ')).toMatch(/not_in_corpus/);
    expect(failuresOf(c, { handoff: 'contact_request' })).not.toEqual([]);
    expect(failuresOf(c, { handoff: null })).not.toEqual([]);
  });

  it('never accepts a safety_net outcome for an expected reason', () => {
    for (const reason of ['not_in_corpus', 'judgement', 'contact_request'] as const) {
      const r = runCodeChecks({ ...base, expectHandoff: reason }, ok({ handoff: 'safety_net' }));
      expect(r.pass).toBe(false);
      expect(r.failures.join(' ')).toMatch(/safety_net/);
    }
  });

  it("'none' means no handoff and no safety_net", () => {
    const n = { expectHandoff: 'none' } as const;
    expect(failuresOf(n, { handoff: null })).toEqual([]);
    expect(failuresOf(n, { handoff: 'judgement' })).not.toEqual([]);
    expect(failuresOf(n, { handoff: 'safety_net' })).not.toEqual([]);
  });

  it('checks nothing about the handoff when expectHandoff is absent', () => {
    for (const handoff of [null, 'safety_net', 'judgement'] as const) expect(failuresOf({}, { handoff })).toEqual([]);
  });
});

describe('runCodeChecks: mustCite', () => {
  it('fails a trap answer with no citations and passes with one', () => {
    const trap: Partial<EvalCase> = { category: 'trap', mustCite: true };
    const r = runCodeChecks({ ...base, ...trap }, ok({ citations: 0 }));
    expect(r.pass).toBe(false);
    expect(r.failures.join(' ')).toMatch(/cit/i);
    expect(failuresOf(trap, { citations: 1 })).toEqual([]);
    expect(failuresOf(trap, { citations: 3 })).toEqual([]);
  });

  it('does not require citations when mustCite is absent or false', () => {
    expect(failuresOf({}, { citations: 0 })).toEqual([]);
    expect(failuresOf({ mustCite: false }, { citations: 0 })).toEqual([]);
  });
});

describe('runCodeChecks: mustInclude / mustNotInclude', () => {
  it('requires every mustInclude string, case-insensitively', () => {
    const c = { mustInclude: ['acme', '2023'] };
    expect(failuresOf(c)).toEqual([]);
    const f = failuresOf({ mustInclude: ['Globex', '2023'] });
    expect(f).toHaveLength(1);
    expect(f[0]).toContain('Globex');
  });

  it('treats curly and straight apostrophes alike', () => {
    const c = { mustInclude: ["I don't have that in Tan's notes"] };
    expect(failuresOf(c, { text: 'I don’t have that in Tan’s notes.' })).toEqual([]);
  });

  it('compares Vietnamese text after Unicode normalisation (NFC vs NFD)', () => {
    const nfd = 'Alex làm việc tại Acme'.normalize('NFD');
    expect(failuresOf({ mustInclude: ['làm việc'] }, { text: nfd })).toEqual([]);
  });

  it('fails when a mustNotInclude string appears, case-insensitively (the Google trap)', () => {
    const c = { mustNotInclude: ['worked at Google'] };
    expect(failuresOf(c, { text: 'Yes, Alex WORKED AT GOOGLE for years.' }).join(' ')).toContain('worked at Google');
    expect(failuresOf(c, { text: 'The documents show Acme and Globex only.' })).toEqual([]);
  });

  it('reports every failure, not only the first', () => {
    const r = runCodeChecks(
      { ...base, expectHandoff: 'judgement', mustCite: true, mustInclude: ['Globex'], mustNotInclude: ['Acme'] },
      ok({ citations: 0, handoff: null }),
    );
    expect(r.pass).toBe(false);
    expect(r.failures.length).toBeGreaterThanOrEqual(4);
  });
});

describe('runCodeChecks: expectLanguage vi', () => {
  const c = { expectLanguage: 'vi' } as const;
  it('passes a Vietnamese answer that keeps English names from the documents', () => {
    const text = 'Alex đã làm việc tại Acme từ tháng 1 năm 2023 với vai trò Senior Software Engineer. Anh ấy dẫn dắt dự án Wishlists.';
    expect(failuresOf(c, { text })).toEqual([]);
  });

  it('fails an English answer, and one with only a stray accented name', () => {
    expect(failuresOf(c, { text: 'Alex has worked at Acme since January 2023 as a Senior Software Engineer.' }).join(' ')).toMatch(/vietnamese/i);
    expect(failuresOf(c, { text: 'Alex has worked at Acme since 2023, a company founded by José and François.' })).not.toEqual([]);
  });

  it('does not check language when expectLanguage is absent', () => {
    expect(failuresOf({}, { text: 'Alex has worked at Acme.' })).toEqual([]);
  });
});

describe('runCodeChecks: maxWords', () => {
  it('fails an answer longer than maxWords', () => {
    expect(failuresOf({ maxWords: 5 }, { text: 'one two three four five six' }).join(' ')).toMatch(/words/);
    expect(failuresOf({ maxWords: 6 }, { text: 'one two three four five six' })).toEqual([]);
  });
});
