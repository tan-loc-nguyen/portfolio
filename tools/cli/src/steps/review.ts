// The review of saved questions: the model groups and drafts, the owner decides, and nothing is written or published unasked.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkContent } from '@portfolio/content-tools';
import { loadCases, type EvalCase } from '@portfolio/content-tools/cases';
import { checksDir, corpusDir, layout } from '@portfolio/content-tools/layout';
import type { CorpusDb, OpenQuestion } from '@portfolio/corpus-tools/db';
import { PROVIDER_KEY_NAMES } from '@portfolio/corpus-tools/eval-keys';
import type { ReviewAssistant, ReviewGroup } from '@portfolio/corpus-tools/review';
import { resolveTarget } from '@portfolio/corpus-tools/target';
import { forForker, portfolioCommand } from '@portfolio/platform-tools/commands';
import { redact } from '@portfolio/platform-tools/run';
import { readState } from '@portfolio/platform-tools/state';
import type { CorpusDoc } from '@portfolio/shared';
import { parseCorpusDir } from '@portfolio/shared/node';
import { stringify } from 'yaml';
import { keysIn } from '../corpusCommand';
import { explainKey } from '../keyHelp';
import { corpusTools } from '../runtime';
import { CancelledError, IncompleteError, UsageError, type Action, type Context } from '../step';
import { noTables, releaseStep } from './release';

/** One review takes the most asked; the rest wait for the next. */
const BATCH = 40;
const PENDING = '.portfolio/review-pending.json';
const CHECKS_HEADER = '# Tests added by the review of saved questions (`npm run portfolio`, Review questions).\n';

const usd = (value: number) => `$${value.toFixed(2)}`;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
// visitors typed this text: no control character of theirs reaches the terminal
const shown = (text: string, max = 300) => {
  const one = text.replace(/\s+/g, ' ').replace(/\p{Cc}/gu, '').trim();
  return one.length > max ? `${one.slice(0, max)}...` : one;
};

const WHY: Record<OpenQuestion['source'], string> = {
  not_in_corpus: 'the assistant said it is not in your documents',
  judgement: 'it asked for a judgement about fit',
  no_sources: 'the reply cited nothing',
};

/** Ids whose changes are written but not yet published. Kept beside the state: it is about this clone. */
function readPending(root: string): number[] {
  try {
    const { ids } = JSON.parse(readFileSync(join(root, PENDING), 'utf8')) as { ids?: unknown };
    return Array.isArray(ids) ? ids.filter((id): id is number => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
}

function writePending(root: string, ids: number[]): void {
  if (ids.length === 0) return rmSync(join(root, PENDING), { force: true });
  mkdirSync(dirname(join(root, PENDING)), { recursive: true });
  writeFileSync(join(root, PENDING), `${JSON.stringify({ ids })}\n`);
}

async function database(ctx: Context): Promise<{ db: CorpusDb; key: string }> {
  const state = readState(ctx.root);
  if (!state.supabase) throw new IncompleteError(`The saved questions are in your hosted Supabase project: run \`${portfolioCommand('supabase')}\` first. Nothing was changed.`);
  const target = await resolveTarget('prod', { state, supabase: ctx.supabase });
  return { db: ctx.corpusDb(target.url, target.serviceRoleKey), key: target.serviceRoleKey };
}

/** For the menu's label: null when it cannot be told, which must never stop the menu. */
export async function openQuestionCount(ctx: Context): Promise<number | null> {
  try {
    return await ctx.task('Counting the saved questions', async () => (await database(ctx)).db.countOpenQuestions(), { quiet: true });
  } catch (error) {
    if (error instanceof CancelledError) throw error;
    return null;
  }
}

/** The model's key, from the shell or .env.local, else pasted for this run only. */
async function assistantFor(ctx: Context): Promise<ReviewAssistant> {
  const tools = await corpusTools(ctx);
  const { provider } = tools.models.judge;
  const env = tools.evalKeyEnv(ctx.root, ctx.env as NodeJS.ProcessEnv);
  const names = PROVIDER_KEY_NAMES[provider];
  if (!env[names.eval]?.trim() && !env[names.chat]?.trim()) {
    explainKey(ctx, names.eval);
    const pasted = (await ctx.ui.password(`${names.eval}: paste a ${provider} key for this review (hidden; used for this run only and not saved. Settings, Eval key saves one)`)).trim();
    if (pasted === '') throw new IncompleteError('No key, so nothing was sent to a model and nothing was changed.');
    env[names.eval] = pasted;
  }
  try {
    return (await ctx.loadEvals()).reviewAssistant({ env });
  } catch (error) {
    throw new IncompleteError(redact(messageOf(error), keysIn(env)));
  }
}

const personal = (ctx: Context) => layout(ctx.root).personal;

function contentProblems(ctx: Context): string[] {
  const { errors } = checkContent(layout(ctx.root), { data: 'personal' });
  if (errors.length > 0) return errors.map(forForker);
  try {
    const checks = checksDir(personal(ctx));
    if (existsSync(checks)) loadCases([layout(ctx.root).genericChecks, checks]);
    return [];
  } catch (error) {
    return [forForker(messageOf(error))];
  }
}

type Change = { path: string; content: string };

/** Writes all of the changes, or none: what was there comes back when the content check then fails. */
function writeChecked(ctx: Context, changes: Change[]): boolean {
  const before = changes.map(({ path }) => ({ path, content: existsSync(path) ? readFileSync(path, 'utf8') : null }));
  for (const { path, content } of changes) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  const problems = contentProblems(ctx);
  if (problems.length === 0) return true;
  for (const { path, content } of before) {
    if (content === null) rmSync(path, { force: true });
    else writeFileSync(path, content);
  }
  ctx.log(`The content check failed with these changes, so the files were put back and nothing was changed:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`, 'error');
  return false;
}

function newCase(ctx: Context, group: ReviewGroup, mustInclude: string[]): { path: string; content: string; yaml: string } {
  const path = join(checksDir(personal(ctx)), 'review.yaml');
  const before = existsSync(path) ? readFileSync(path, 'utf8') : CHECKS_HEADER;
  const words = group.question.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  const base = ['review', words, Math.min(...group.ids)].filter(Boolean).join('-');
  // ids start again after a database reset
  let id = base;
  for (let n = 2; new RegExp(`^- id: ${id}$`, 'm').test(before); n++) id = `${base}-${n}`;
  const entry: EvalCase = { id, category: 'fact', question: group.question, expectHandoff: 'none', mustCite: true, ...(mustInclude.length > 0 && { mustInclude }) };
  const yaml = stringify([entry], { lineWidth: 0 });
  return { path, content: `${before.trimEnd()}\n\n${yaml}`, yaml };
}

const indented = (text: string) => text.trimEnd().split('\n').map((line) => `    ${line}`).join('\n');

type Decision = 'answer' | 'test' | 'ignore' | 'later' | 'stop';

function describe(ctx: Context, group: ReviewGroup, members: OpenQuestion[], at: string): void {
  const times = members.reduce((sum, q) => sum + q.times, 0);
  const lines = [`  asked ${times} time${times === 1 ? '' : 's'}; saved because ${[...new Set(members.map((q) => WHY[q.source]))].join('; ')}`];
  for (const member of members.slice(0, 3)) {
    if (member.previousQuestion) lines.push(`  asked after: ${shown(member.previousQuestion, 200)}`);
    lines.push(`  a visitor wrote: ${shown(member.question)}`);
    if (member.reply) lines.push(`  the reply was: ${shown(member.reply)}`);
  }
  if (members.length > 3) lines.push(`  and ${members.length - 3} more like these`);
  lines.push(group.kind === 'covered' ? `  your ${group.slug} document seems to answer this already (${shown(group.why)})` : `  ${shown(group.why)}`);
  ctx.log(`${at} ${shown(group.question)}`, 'step');
  ctx.log(lines.join('\n'));
}

/** Shows the changes and writes them after a yes. True when they are on disk. */
async function offer(ctx: Context, changes: Change[], preview: string, question: string): Promise<boolean> {
  ctx.log(preview);
  if (!(await ctx.ui.confirm(question, false))) {
    ctx.log('Nothing was written. The question stays for a later review.');
    return false;
  }
  return writeChecked(ctx, changes);
}

async function answerGroup(ctx: Context, assistant: ReviewAssistant, docs: CorpusDoc[], group: ReviewGroup, members: OpenQuestion[]): Promise<boolean> {
  const answer = (await ctx.ui.text(`Your answer, in your own words (the draft costs at most ${usd(assistant.draftCostUsd(docs))}). Enter with nothing to skip.`, '')).trim();
  if (answer === '') return false;
  let drafted;
  try {
    drafted = await ctx.task('Drafting the change', () => assistant.draft(docs, { question: group.question, variants: members.map((q) => q.question), answer }));
  } catch (error) {
    if (error instanceof CancelledError) throw error;
    ctx.log(`No draft: ${messageOf(error)}. The question stays for a later review.`, 'error');
    return false;
  }
  const { slug, addition, mustInclude } = drafted.draft;
  const path = join(corpusDir(personal(ctx)), `${slug}.md`);
  const test = newCase(ctx, group, mustInclude);
  const preview = [`Add to the end of data/personal/corpus/${slug}.md:`, indented(addition), 'Add this test to data/personal/checks/review.yaml:', indented(test.yaml)].join('\n');
  const document = `${readFileSync(path, 'utf8').trimEnd()}\n\n${addition}\n`;
  return offer(ctx, [{ path, content: document }, { path: test.path, content: test.content }], preview, 'Write these changes?');
}

async function addTest(ctx: Context, group: ReviewGroup): Promise<boolean> {
  const test = newCase(ctx, group, group.mustInclude);
  return offer(ctx, [{ path: test.path, content: test.content }], `Add this test to data/personal/checks/review.yaml:\n${indented(test.yaml)}`, 'Add this test?');
}

async function reviewQuestions(ctx: Context, db: CorpusDb, questions: OpenQuestion[]): Promise<void> {
  const corpus = corpusDir(personal(ctx));
  if (!existsSync(corpus)) throw new IncompleteError(`The review adds to data/personal/corpus, which is missing: run \`${portfolioCommand('data')}\` first. Nothing was changed.`);
  const problems = contentProblems(ctx);
  if (problems.length > 0) throw new IncompleteError(`Fix these first, so a new change can be checked:\n${problems.map((problem) => `  - ${problem}`).join('\n')}\nNothing was changed.`);
  let docs = await parseCorpusDir(corpus);
  const assistant = await assistantFor(ctx);
  ctx.log(
    `Grouping sends ${questions.length} saved question${questions.length === 1 ? '' : 's'}, with their replies, and your documents to ${assistant.model}. It costs at most ${usd(assistant.groupCostUsd(docs, questions))}. Each draft after it costs at most ${usd(assistant.draftCostUsd(docs))}.`,
  );
  if (!(await ctx.ui.confirm('Group them now? This is a paid model call.', false))) return void ctx.log('Nothing was sent or changed.');

  const grouped = await ctx.task('Grouping the questions', () => assistant.group(docs, questions));
  if (grouped.costUsd !== null) ctx.log(`Grouping cost about ${usd(grouped.costUsd)}.`);
  const byId = new Map(questions.map((q) => [q.id, q]));
  const membersOf = (group: ReviewGroup) => group.ids.flatMap((id) => byId.get(id) ?? []);
  const times = (group: ReviewGroup) => membersOf(group).reduce((sum, q) => sum + q.times, 0);

  const noise = grouped.groups.filter((group) => group.kind === 'noise');
  if (noise.length > 0) {
    const ids = noise.flatMap((group) => group.ids);
    ctx.log(['Nothing to add for these:', ...ids.flatMap((id) => byId.get(id) ?? []).map((q) => `  - ${shown(q.question, 120)}`)].join('\n'));
    if (await ctx.ui.confirm(`Ignore these ${ids.length}? They look like greetings, off-topic questions or attempts to change the assistant.`, false)) {
      await db.setQuestionStatus(ids, 'ignored');
    }
  }

  const rest = grouped.groups.filter((group) => group.kind !== 'noise').sort((a, b) => times(b) - times(a));
  for (const [index, group] of rest.entries()) {
    describe(ctx, group, membersOf(group), `(${index + 1} of ${rest.length})`);
    const decision = await ctx.ui.select<Decision>(
      'What do you want to do with it?',
      [
        ...(group.kind === 'covered' ? [{ value: 'test' as const, label: 'Add a test: my documents already answer it' }] : []),
        { value: 'answer' as const, label: group.kind === 'covered' ? 'Answer it: add more to my documents' : 'Answer it' },
        { value: 'ignore' as const, label: 'Ignore it' },
        { value: 'later' as const, label: 'Later' },
        { value: 'stop' as const, label: 'Stop reviewing' },
      ],
      'later',
    );
    if (decision === 'stop') return;
    if (decision === 'ignore') await db.setQuestionStatus(group.ids, 'ignored');
    if (decision !== 'answer' && decision !== 'test') continue;
    const written = decision === 'test' ? await addTest(ctx, group) : await answerGroup(ctx, assistant, docs, group, membersOf(group));
    if (!written) continue;
    // saved at once: a later stop must not lose what is already in the files
    writePending(ctx.root, [...new Set([...readPending(ctx.root), ...group.ids])]);
    ctx.log('Written. It is marked as answered after you publish.', 'success');
    docs = await parseCorpusDir(corpus);
  }
}

async function publish(ctx: Context, db: CorpusDb, release: (ctx: Context) => Promise<void>): Promise<void> {
  const ids = readPending(ctx.root);
  if (ids.length === 0) return;
  ctx.log(`${ids.length} reviewed question${ids.length === 1 ? ' waits' : 's wait'} to be published. Publishing sends everything in data/personal as it is now, other edits included. It shows what the tests cost before they run.`);
  const choice = await ctx.ui.select<'publish' | 'mark' | 'later'>(
    'Publish now?',
    [
      { value: 'publish', label: 'Test and publish now' },
      { value: 'mark', label: 'I already published these changes: mark them as answered' },
      { value: 'later', label: 'Later' },
    ],
    'later',
  );
  const open = 'They stay open: choose Review questions again to publish them.';
  if (choice === 'later') return void ctx.log(open);
  if (choice === 'publish') {
    try {
      await release(ctx);
    } catch (error) {
      ctx.log(open);
      throw error;
    }
  }
  await db.setQuestionStatus(ids, 'answered');
  writePending(ctx.root, []);
  ctx.log(`Marked ${ids.length} as answered.`, 'success');
}

async function run(ctx: Context, release: (ctx: Context) => Promise<void>): Promise<void> {
  if (!ctx.interactive) throw new UsageError(`The review asks about every change, so it runs only in the menu: run \`${portfolioCommand()}\` and choose Review questions. Nothing was done.`);
  const { db, key } = await database(ctx);
  let open: OpenQuestion[];
  let total: number;
  try {
    [open, total] = await ctx.task('Reading the saved questions', async () => [await db.listOpenQuestions(BATCH), await db.countOpenQuestions()] as const, { quiet: true });
  } catch (error) {
    if (noTables(error)) throw new IncompleteError(`The live database does not have the review functions yet: they arrive with a deploy (\`${portfolioCommand()}\`, Deploy now, or a push to main). Nothing was changed.`);
    throw new IncompleteError(`The saved questions could not be read: ${redact(messageOf(error), [key])}`);
  }
  const waiting = new Set(readPending(ctx.root));
  const fresh = open.filter((q) => !waiting.has(q.id));
  if (fresh.length === 0) ctx.log('No new questions to review.');
  else {
    if (total > BATCH) ctx.log(`${total} are saved. This review takes the ${BATCH} asked most; run it again for the rest.`);
    await reviewQuestions(ctx, db, fresh);
  }
  await publish(ctx, db, release);
}

/** `release` is a parameter so a test can stand in for the publish. */
export const reviewActionWith = (release: (ctx: Context) => Promise<void>): Action => ({
  id: 'review',
  title: 'Review saved questions',
  run: (ctx: Context) => run(ctx, release),
});

export const reviewAction: Action = reviewActionWith((ctx) => releaseStep.run(ctx, {}));
