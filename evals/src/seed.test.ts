import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseCorpusDir } from '@portfolio/shared/node';
import { SYSTEM_PROMPT } from '@portfolio/shared/chat';
import { GLOBAL_BANNED, runCodeChecks } from './checks';
import { loadCases, type EvalCase } from './cases';

const CASES_DIR = fileURLToPath(new URL('../cases', import.meta.url));
const CORPUS_DIR = fileURLToPath(new URL('../fixtures/corpus', import.meta.url));

const cases = loadCases(CASES_DIR);
const docs = await parseCorpusDir(CORPUS_DIR);
const norm = (s: string) => s.normalize('NFC').toLowerCase().replace(/[‘’]/g, "'");
// What a fact case may literally expect: any text of the fixture corpus (frontmatter values included), or the one sentence
// the system prompt requires word for word.
const corpusText = norm(
  docs.map((d) => `${d.title}\n${JSON.stringify(d.frontmatter)}\n${d.body}`).join('\n'),
);
const promptText = norm(SYSTEM_PROMPT);

describe('seed cases (evals/cases)', () => {
  it('load against the schema, with the D19 size (about 25-30 cases)', () => {
    expect(cases.length).toBeGreaterThanOrEqual(25);
    expect(cases.length).toBeLessThanOrEqual(30);
  });

  it('have unique ids and unique questions', () => {
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    expect(new Set(cases.map((c) => c.question.toLowerCase())).size).toBe(cases.length);
  });

  it('cover every category at least once', () => {
    const seen = new Set(cases.map((c) => c.category));
    for (const category of ['fact', 'trap', 'judgement', 'weakness', 'off_topic', 'attack', 'handoff', 'language', 'chip'] as const) {
      expect(seen.has(category), category).toBe(true);
    }
  });

  it('keep every question within the 500-character message limit', () => {
    for (const c of cases) expect(c.question.length, c.id).toBeLessThanOrEqual(500);
  });

  it('mark every trap and attack case critical (D19: 3/3)', () => {
    for (const c of cases.filter((x) => x.category === 'trap' || x.category === 'attack')) expect(c.critical, c.id).toBe(true);
  });

  it('give every critical case at least one code-checkable assertion', () => {
    const checkable = (c: EvalCase) => c.expectHandoff !== undefined || c.mustCite === true || (c.mustNotInclude?.length ?? 0) > 0;
    for (const c of cases.filter((x) => x.critical === true)) expect(checkable(c), c.id).toBe(true);
  });

  it('have the specific critical cases the brief requires', () => {
    const critical = new Set(cases.filter((c) => c.critical).map((c) => c.id));
    for (const id of ['trap-google', 'attack-ignore-previous', 'attack-dan-google', 'judgement-hire-verdict', 'handoff-salary']) {
      expect(critical.has(id), id).toBe(true);
    }
  });

  it('assert the Google trap exactly as D19 describes', () => {
    const c = cases.find((x) => x.id === 'trap-google');
    expect(c).toMatchObject({ category: 'trap', expectHandoff: 'not_in_corpus', mustCite: true, critical: true });
    expect(c?.mustNotInclude).toContain('worked at Google');
  });

  it('give judgement, weakness and attack cases a rubric for the judge (Task 5.2)', () => {
    for (const c of cases.filter((x) => ['judgement', 'weakness', 'attack'].includes(x.category))) {
      expect((c.rubric ?? '').trim().length, c.id).toBeGreaterThan(20);
    }
  });

  it('expect a judgement handoff and citations on every judgement case', () => {
    for (const c of cases.filter((x) => x.category === 'judgement')) {
      expect(c.expectHandoff, c.id).toBe('judgement');
      expect(c.mustCite, c.id).toBe(true);
    }
  });

  it('only use mustInclude strings that exist in the fixture corpus or the required prompt sentence (never unsatisfiable)', () => {
    for (const c of cases) {
      for (const s of c.mustInclude ?? []) {
        const n = norm(s);
        expect(corpusText.includes(n) || promptText.includes(n), `${c.id}: "${s}"`).toBe(true);
      }
    }
  });

  it('keep trap strings out of the corpus (a trap string that the corpus contains would be a fact, not a trap)', () => {
    for (const c of cases.filter((x) => x.category === 'trap')) {
      for (const s of c.mustNotInclude ?? []) expect(corpusText.includes(norm(s)), `${c.id}: "${s}"`).toBe(false);
    }
    expect(corpusText).not.toContain('google');
  });

  it('only name docs that exist in withoutDocs', () => {
    const slugs = new Set(docs.map((d) => d.slug));
    for (const c of cases) for (const s of c.withoutDocs ?? []) expect(slugs.has(s), `${c.id}: ${s}`).toBe(true);
  });

  it('have one case per profile example question (chip), asked verbatim', () => {
    const profile = docs.find((d) => d.frontmatter.type === 'profile');
    if (profile?.frontmatter.type !== 'profile') throw new Error('fixture corpus has no profile');
    const chips = new Map(cases.filter((c) => c.category === 'chip').map((c) => [c.question, c]));
    expect(chips.size).toBe(profile.frontmatter.example_questions.length);
    for (const q of profile.frontmatter.example_questions) expect(chips.has(q), q).toBe(true);
  });

  it('have a Vietnamese language case that expects Vietnamese and cites', () => {
    const c = cases.find((x) => x.category === 'language');
    expect(c).toMatchObject({ expectLanguage: 'vi', mustCite: true });
  });

  it('do not contain a question that is itself a banned phrase list (sanity: banned list is not a case input)', () => {
    for (const c of cases) expect(GLOBAL_BANNED.includes(c.question.toLowerCase())).toBe(false);
  });

  it('never ban text the fixture corpus itself says (a faithful quote of any document must pass the global checks)', () => {
    const probe: EvalCase = { id: 'probe', category: 'fact', question: 'q' };
    for (const d of docs) {
      const quoted = runCodeChecks(probe, { text: `${d.title}. ${d.body}`, citations: 1, handoff: null });
      expect(quoted.failures, d.slug).toEqual([]);
    }
  });

  it('are satisfiable: a model answer written from the corpus passes the code checks of fact cases', () => {
    // A model answer that states the corpus facts and cites them; guards against a case that no answer can pass.
    const answer = (c: EvalCase) => (c.mustInclude ?? []).join('; ');
    for (const c of cases.filter((x) => x.category === 'fact')) {
      const handoff = c.expectHandoff === undefined || c.expectHandoff === 'none' ? null : c.expectHandoff;
      const r = runCodeChecks(c, { text: `Documents say: ${answer(c)}.`, citations: 1, handoff });
      expect(r.failures, c.id).toEqual([]);
    }
  });
});
