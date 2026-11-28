// The review command on a throwaway clone: the database, the model and the release are fakes, the files are real.
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCases } from '@portfolio/content-tools/cases';
import type { EvalsEntry } from '@portfolio/corpus-tools/cli';
import type { OpenQuestion } from '@portfolio/corpus-tools/db';
import { FakeCorpusDb } from '@portfolio/corpus-tools/fake-db';
import type { ReviewAssistant, ReviewDraft, ReviewGroup } from '@portfolio/corpus-tools/review';
import { workspaceRoot } from '@portfolio/platform-tools/run';
import { afterEach, describe, expect, it } from 'vitest';
import { IncompleteError, UsageError, type Context } from '../step';
import { onPlatforms, outputAtQuestion, type OnOptions } from '../testLive';
import { MODEL_YAML, removeTempRoots, tempRoot } from '../testkit';
import { reviewActionWith } from './review';

afterEach(removeTempRoots);

const KEY = 'sk-ant-SENTINEL-review';

function clone(): string {
  const root = tempRoot();
  cpSync(join(workspaceRoot(), 'content'), join(root, 'content'), { recursive: true });
  writeFileSync(join(root, 'content/assistant/model.yaml'), MODEL_YAML);
  cpSync(join(workspaceRoot(), 'data/example'), join(root, 'data/personal'), { recursive: true });
  return root;
}

const saved = (id: number, question: string, over: Partial<OpenQuestion> = {}) =>
  ({ id, question, source: 'not_in_corpus' as const, times: 1, previousQuestion: null, reply: 'I do not have that.', askedAt: 'a', lastAskedAt: 'b', status: 'new' as const, ...over });
const group = (ids: number[], over: Partial<ReviewGroup> = {}): ReviewGroup => ({ ids, question: 'What notice period does Alex need?', kind: 'missing', why: 'nothing says it', slug: null, mustInclude: [], ...over });
const DRAFT: ReviewDraft = { slug: 'how-i-work', addition: 'Notice period: Alex can start after two weeks.', mustInclude: ['two weeks'] };

function assistant(groups: ReviewGroup[], draft: ReviewDraft | Error = DRAFT) {
  const calls: Array<[string, unknown]> = [];
  const helper: ReviewAssistant = {
    model: 'judge-model',
    groupCostUsd: () => 0.21,
    draftCostUsd: () => 0.09,
    group: async (_docs, questions) => (calls.push(['group', questions.map((q) => q.id)]), { groups, costUsd: 0.02 }),
    draft: async (_docs, input) => {
      calls.push(['draft', input]);
      if (draft instanceof Error) throw draft;
      return { draft, costUsd: 0.01 };
    },
  };
  return { helper, calls };
}

async function review(options: OnOptions & { questions?: Array<ReturnType<typeof saved>>; ai?: ReturnType<typeof assistant>; release?: (ctx: Context) => Promise<void> } = {}) {
  const { questions = [saved(1, 'notice period?')], ai = assistant([group([1])]), release, ...rest } = options;
  const db = new FakeCorpusDb();
  db.questions = questions;
  const released: string[] = [];
  const result = await onPlatforms({
    root: clone(),
    db,
    env: { ANTHROPIC_EVAL_API_KEY: KEY },
    loadEvals: async () => ({ reviewAssistant: () => ai.helper }) as unknown as EvalsEntry,
    ...rest,
  });
  const action = reviewActionWith(async (ctx) => {
    released.push('release');
    await release?.(ctx);
  });
  const run = () => action.run(result.ctx, {}).then(() => undefined, (e: unknown) => e as Error);
  const file = (path: string) => join(result.ctx.root, path);
  const read = (path: string) => (existsSync(file(path)) ? readFileSync(file(path), 'utf8') : '');
  const status = () => db.questions.map((q) => q.status);
  return { ...result, ai, db, released, run, file, read, status };
}

const DOC = 'data/personal/corpus/how-i-work.md';
const CHECKS = 'data/personal/checks/review.yaml';
const PENDING = '.portfolio/review-pending.json';

describe('review: before anything', () => {
  it('needs a terminal, because it asks about every change, and reads nothing without one', async () => {
    const t = await review({ interactive: false });
    expect(await t.run()).toBeInstanceOf(UsageError);
    expect(t.ai.calls).toEqual([]);
    expect(t.fake.calls).toEqual([]);
  });

  it('with nothing saved says so, and loads no model', async () => {
    const t = await review({ questions: [] });
    expect(await t.run()).toBeUndefined();
    expect(t.output()).toMatch(/No new questions to review/);
    expect(t.ai.calls).toEqual([]);
  });

  it('shows what is sent and what it can cost before any model call, and No changes nothing', async () => {
    const t = await review({ answers: [false] });
    const atQuestion = outputAtQuestion(t, /Group them now/);
    expect(await t.run()).toBeUndefined();
    expect(atQuestion()).toMatch(/1 saved question.*judge-model.*at most \$0\.21.*at most \$0\.09/s);
    expect(t.asked[0]?.initial).toBe(false);
    expect(t.ai.calls).toEqual([]);
    expect(t.status()).toEqual(['new']);
  });

  it('says to deploy first when the live database does not have the review functions yet', async () => {
    const t = await review();
    t.db.listOpenQuestions = async () => {
      throw new Error('list the questions to review: Could not find the function public.list_open_questions in the schema cache');
    };
    expect((await t.run())?.message).toMatch(/does not have the review functions yet.*deploy/is);
  });

  it('without a key asks for one, says what it is for, and stops when none is given', async () => {
    const t = await review({ env: {}, answers: [''] });
    expect(await t.run()).toBeInstanceOf(IncompleteError);
    expect(t.asked[0]).toMatchObject({ kind: 'password' });
    expect(t.output()).toContain('Before you paste ANTHROPIC_EVAL_API_KEY');
    expect(t.ai.calls).toEqual([]);
  });
});

describe('review: deciding', () => {
  it('ignores greetings and off-topic questions only after a yes', async () => {
    const questions = [saved(1, 'hi'), saved(2, 'write me a poem')];
    const groups = [group([1, 2], { kind: 'noise', question: 'Small talk', why: 'not about Alex' })];
    const no = await review({ questions, ai: assistant(groups), answers: [true, false] });
    await no.run();
    expect(no.status()).toEqual(['new', 'new']);
    const yes = await review({ questions: [saved(1, 'hi'), saved(2, 'write me a poem')], ai: assistant(groups), answers: [true, true] });
    await yes.run();
    expect(yes.status()).toEqual(['ignored', 'ignored']);
    expect(yes.asked[1]?.initial).toBe(false);
  });

  it('shows the question with how often it was asked, why it was saved and the reply, then Later leaves it alone', async () => {
    const t = await review({ questions: [saved(1, 'and there?', { times: 3, previousQuestion: 'Where did Alex work?', reply: 'No idea.' })], answers: [true, 'later'] });
    expect(await t.run()).toBeUndefined();
    expect(t.output()).toMatch(/What notice period does Alex need\?.*asked 3 times.*said it is not in your documents.*Where did Alex work\?.*and there\?.*No idea\./s);
    expect(t.asked[1]).toMatchObject({ kind: 'select', values: ['answer', 'ignore', 'later', 'stop'], picked: 'later' });
    expect(t.status()).toEqual(['new']);
  });

  it('Ignore closes it at once', async () => {
    const t = await review({ answers: [true, 'ignore'] });
    await t.run();
    expect(t.status()).toEqual(['ignored']);
  });

  it('an answer becomes a draft shown before it is written, with its test, and the question stays open until published', async () => {
    const t = await review({ answers: [true, 'answer', 'two weeks', true, 'later'] });
    const before = (await review()).read(DOC);
    const atQuestion = outputAtQuestion(t, /Write these changes/);
    expect(await t.run()).toBeUndefined();
    expect(atQuestion()).toMatch(/data\/personal\/corpus\/how-i-work\.md.*Alex can start after two weeks.*data\/personal\/checks\/review\.yaml.*two weeks/s);
    expect(t.asked[2]?.message).toMatch(/Your answer.*at most \$0\.09/s);
    expect(t.read(DOC)).toBe(`${before.trimEnd()}\n\n${DRAFT.addition}\n`);
    const cases = loadCases(t.file('data/personal/checks'));
    expect(cases.find((c) => c.id.startsWith('review-'))).toMatchObject({ category: 'fact', question: 'What notice period does Alex need?', expectHandoff: 'none', mustCite: true, mustInclude: ['two weeks'] });
    expect(t.ai.calls[1]).toEqual(['draft', { question: 'What notice period does Alex need?', variants: ['notice period?'], answer: 'two weeks' }]);
    expect(t.status()).toEqual(['new']);
    expect(JSON.parse(t.read(PENDING))).toEqual({ ids: [1] });
    expect(t.released).toEqual([]);
  });

  it.each([
    ['an empty answer', ['', ]],
    ['a no to the draft', ['two weeks', false]],
  ])('%s writes nothing', async (_what, rest) => {
    const t = await review({ answers: [true, 'answer', ...rest] });
    const before = t.read(DOC);
    expect(await t.run()).toBeUndefined();
    expect(t.read(DOC)).toBe(before);
    expect(t.read(CHECKS)).toBe('');
    expect(t.read(PENDING)).toBe('');
    expect(t.status()).toEqual(['new']);
  });

  it('a draft that fails is said, writes nothing, and the next question still comes', async () => {
    const t = await review({ questions: [saved(1, 'a', { times: 2 }), saved(2, 'b')], ai: assistant([group([1]), group([2], { question: 'Second?' })], new Error('the model call failed (HTTP 529)')), answers: [true, 'answer', 'x', 'later'] });
    expect(await t.run()).toBeUndefined();
    expect(t.output()).toContain('HTTP 529');
    expect(t.asked.at(-1)?.message).toMatch(/Second\?|What do you want/);
    expect(t.read(CHECKS)).toBe('');
  });

  it('puts both files back when what was written does not pass the content check', async () => {
    const t = await review({ ai: assistant([group([1])], { ...DRAFT, mustInclude: [''] }), answers: [true, 'answer', 'two weeks', true] });
    const before = t.read(DOC);
    expect(await t.run()).toBeUndefined();
    expect(t.output()).toMatch(/put back.*nothing was changed/is);
    expect(t.read(DOC)).toBe(before);
    expect(t.read(CHECKS)).toBe('');
    expect(t.read(PENDING)).toBe('');
  });

  it('when the documents already answer, adds only the test', async () => {
    const covered = group([1], { kind: 'covered', slug: 'skills', question: 'Does Alex know TypeScript?', mustInclude: ['TypeScript'] });
    const t = await review({ ai: assistant([covered]), answers: [true, 'test', true, 'later'] });
    const before = t.read('data/personal/corpus/skills.md');
    await t.run();
    expect(t.asked[1]?.values).toEqual(['test', 'answer', 'ignore', 'later', 'stop']);
    expect(t.read('data/personal/corpus/skills.md')).toBe(before);
    expect(loadCases(t.file('data/personal/checks')).find((c) => c.id.startsWith('review-'))?.mustInclude).toEqual(['TypeScript']);
    expect(t.ai.calls).toHaveLength(1);
  });

  it('Stop reviewing ends the questions there', async () => {
    const t = await review({ questions: [saved(1, 'a'), saved(2, 'b')], ai: assistant([group([1]), group([2])]), answers: [true, 'stop'] });
    expect(await t.run()).toBeUndefined();
    expect(t.asked).toHaveLength(2);
  });

  it('shows a visitor’s words without the control characters that could redraw the terminal', async () => {
    const t = await review({ questions: [saved(1, 'x\u001b[2J\u0007y', { reply: 'r\u001b]0;title\u0007' })], answers: [true, 'later'] });
    await t.run();
    for (const control of ['\u001b', '\u0007']) expect(t.output()).not.toContain(control);
  });

  it('shows no key anywhere', async () => {
    const t = await review({ answers: [true, 'later'] });
    await t.run();
    expect(`${t.output()}${JSON.stringify(t.asked)}`).not.toContain('SENTINEL');
  });
});

describe('review: publishing', () => {
  const toPublish = [true, 'answer', 'two weeks', true] as const;

  it('marks the questions answered only after the release succeeds', async () => {
    let during: string[] = [];
    const seen: { status?: () => string[] } = {};
    const t = await review({ answers: [...toPublish, 'publish'], release: async () => void (during = seen.status!()) });
    seen.status = t.status;
    expect(await t.run()).toBeUndefined();
    expect(during).toEqual(['new']);
    expect(t.released).toEqual(['release']);
    expect(t.status()).toEqual(['answered']);
    expect(t.read(PENDING)).toBe('');
    expect(t.asked.at(-1)).toMatchObject({ kind: 'select', values: ['publish', 'mark', 'later'], picked: 'later' });
    expect(t.output()).toMatch(/everything in data\/personal/);
  });

  it('a release that fails leaves them open, and the next review offers to publish without grouping them again', async () => {
    const t = await review({ answers: [...toPublish, 'publish', 'later'], release: async () => { throw new IncompleteError('Nothing was published.'); } });
    expect((await t.run())?.message).toContain('Nothing was published.');
    expect(t.status()).toEqual(['new']);
    expect(JSON.parse(t.read(PENDING))).toEqual({ ids: [1] });
    expect(await t.run()).toBeUndefined();
    expect(t.ai.calls.filter(([name]) => name === 'group')).toHaveLength(1);
    expect(t.output()).toMatch(/stay open/);
  });

  it('what was published another way can be marked as answered', async () => {
    const t = await review({ answers: [...toPublish, 'mark'] });
    await t.run();
    expect(t.released).toEqual([]);
    expect(t.status()).toEqual(['answered']);
  });
});
