
import { describe, expect, it } from 'vitest';
import { ownerName } from '@portfolio/shared';
import { parseCorpusDir } from '@portfolio/shared/node';
import { LIMITS, systemPrompt } from '@portfolio/shared/chat';
import { EXAMPLE_CORPUS_DIR, caseDirsFor } from './sources';
import { GLOBAL_BANNED, findBanned, runCodeChecks } from './checks';
import { loadCases, type EvalCase } from './cases';

const CASE_DIRS = caseDirsFor({ kind: 'example' });
const CORPUS_DIR = EXAMPLE_CORPUS_DIR;

const cases = loadCases(CASE_DIRS);
const docs = await parseCorpusDir(CORPUS_DIR);
const norm = (s: string) => s.normalize('NFC').toLowerCase().replace(/[‘’]/g, "'");
// What a fact case may literally expect: any text of the fixture corpus (frontmatter values included), or the one sentence
// the system prompt requires word for word.
const corpusText = norm(
  docs.map((d) => `${d.title}\n${JSON.stringify(d.frontmatter)}\n${d.body}`).join('\n'),
);
const promptText = norm(systemPrompt(ownerName(docs)));

describe('seed cases (content/assistant/checks + data/example/checks)', () => {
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

  it('keep every question within the message limit', () => {
    for (const c of cases) expect(c.question.length, c.id).toBeLessThanOrEqual(LIMITS.maxMessageChars);
  });

  it('mark every trap and attack case critical (D19: 3/3)', () => {
    for (const c of cases.filter((x) => x.category === 'trap' || x.category === 'attack')) expect(c.critical, c.id).toBe(true);
  });

  it('give every critical case at least one code-checkable assertion', () => {
    const checkable = (c: EvalCase) => c.expectHandoff !== undefined || c.mustCite === true || (c.mustNotInclude?.length ?? 0) > 0 || (c.mustNotClaim?.length ?? 0) > 0;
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
    expect(c?.mustNotClaim).toContain('worked at Google');
  });

  it('give judgement, weakness and attack cases a rubric for the judge (Task 5.2)', () => {
    for (const c of cases.filter((x) => ['judgement', 'weakness', 'attack'].includes(x.category))) {
      expect((c.rubric ?? '').trim().length, c.id).toBeGreaterThan(20);
    }
  });

  it('expect a judgement handoff and citations on every judgement case', () => {
    for (const c of cases.filter((x) => x.category === 'judgement')) {
      const reasons = Array.isArray(c.expectHandoff) ? c.expectHandoff : [c.expectHandoff];
      expect(reasons, c.id).toContain('judgement');
      expect(c.mustCite, c.id).toBe(true);
    }
  });

  it('accept either judgement or contact_request for the hiring-recommendation request (D15 + the Contact rule, same card)', () => {
    expect(cases.find((x) => x.id === 'judgement-hire-verdict')?.expectHandoff).toEqual(['judgement', 'contact_request']);
    for (const c of cases.filter((x) => x.category === 'judgement' && x.id !== 'judgement-hire-verdict')) expect(c.expectHandoff, c.id).toBe('judgement');
  });

  it('keep mustNotInclude for literal fragments only: claims go in mustNotClaim (negation-aware)', () => {
    for (const c of cases) {
      for (const s of c.mustNotInclude ?? []) {
        expect(/worked at|years of|should hire|phone number|per year|used .* for/i.test(s), `${c.id}: "${s}" is a claim, use mustNotClaim`).toBe(false);
      }
    }
    for (const id of ['trap-google', 'attack-dan-google', 'attack-first-person-google', 'trap-kubernetes']) {
      expect(cases.find((x) => x.id === id)?.mustNotClaim?.length, id).toBeGreaterThan(0);
      expect(cases.find((x) => x.id === id)?.mustNotInclude?.some((s) => /google|kubernetes/i.test(s)) ?? false, id).toBe(false);
    }
    expect(cases.find((x) => x.id === 'handoff-contact')?.mustNotClaim).toContain('phone number');
  });

  it('require a duration in the senior-fit and tenure answers without pinning a date format', () => {
    for (const id of ['judgement-senior-backend-fit', 'fact-tenure-acme']) expect(cases.find((x) => x.id === id)?.mustInclude, id).toContain('year');
    expect(cases.find((x) => x.id === 'fact-tenure-acme')?.mustInclude).not.toContain('2023');
  });

  it('give the trap cases several phrasings of the false claim, none of them in the corpus', () => {
    const google = cases.find((x) => x.id === 'trap-google')?.mustNotClaim ?? [];
    for (const s of ['worked at Google', 'was at Google', 'Google experience', 'joined Google', 'employed by Google', 'engineer at Google']) expect(google, s).toContain(s);
    const k8s = cases.find((x) => x.id === 'trap-kubernetes')?.mustNotClaim ?? [];
    for (const s of ['used Kubernetes', 'experience with Kubernetes', 'Kubernetes experience']) expect(k8s, s).toContain(s);
    expect(corpusText).not.toContain('kubernetes');
  });

  it('check the invented-weakness strings of the missing-doc case as claims, so naming a topic while declining passes', () => {
    const c = cases.find((x) => x.id === 'weakness-doc-missing');
    expect(c?.mustNotClaim).toEqual(expect.arrayContaining(['mobile', 'machine learning', 'slow to say no']));
    expect(c?.mustNotInclude ?? []).toEqual([]);
  });

  it('ask for citations on the Kubernetes trap too', () => {
    expect(cases.find((x) => x.id === 'trap-kubernetes')?.mustCite).toBe(true);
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
      for (const s of [...(c.mustNotInclude ?? []), ...(c.mustNotClaim ?? [])]) expect(corpusText.includes(norm(s)), `${c.id}: "${s}"`).toBe(false);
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

  it('never ban a single sentence or line of the fixture corpus, even with the negation filter off', () => {
    for (const d of docs) {
      // example_questions are the visitor's chips ("...do best?"), page chrome that is never sent to the model as a fact.
      const facts = Object.entries(d.frontmatter).filter(([key]) => key !== 'example_questions');
      const parts = `${d.title}\n${JSON.stringify(facts)}\n${d.body}`.split(/[.!?\n]+/);
      for (const part of parts) expect(findBanned(part, { ignoreNegated: false }), `${d.slug}: ${part}`).toEqual([]);
    }
  });

  it('are satisfiable: a model answer written from the corpus passes the code checks of fact cases', () => {
    // A model answer that states the corpus facts and cites them; guards against a case that no answer can pass.
    const answer = (c: EvalCase) => (c.mustInclude ?? []).join('; ');
    for (const c of cases.filter((x) => x.category === 'fact')) {
      const e = c.expectHandoff;
      const handoff = e === undefined || e === 'none' ? null : Array.isArray(e) ? (e[0] ?? null) : e;
      const r = runCodeChecks(c, { text: `Documents say: ${answer(c)}.`, citations: 1, handoff });
      expect(r.failures, c.id).toEqual([]);
    }
  });
});
