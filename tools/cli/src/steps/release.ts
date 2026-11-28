// Publishing data/personal to the hosted project, evals picked after their cost is shown, and rolling back.
import { existsSync, readdirSync } from 'node:fs';
import { checkContent } from '@portfolio/content-tools';
import { CATEGORIES } from '@portfolio/content-tools/cases';
import { checksDir, corpusDir, layout } from '@portfolio/content-tools/layout';
import type { EvalsEntry, GateEstimate } from '@portfolio/corpus-tools/cli';
import type { CorpusDb } from '@portfolio/corpus-tools/db';
import { PROVIDER_KEY_NAMES } from '@portfolio/corpus-tools/eval-keys';
import type { EvalChoice } from '@portfolio/corpus-tools/release';
import { resolveTarget } from '@portfolio/corpus-tools/target';
import { forForker, portfolioCommand } from '@portfolio/platform-tools/commands';
import { redact } from '@portfolio/platform-tools/run';
import { readState } from '@portfolio/platform-tools/state';
import { parseCorpusDir } from '@portfolio/shared/node';
import { keysIn, runCorpusCommand } from '../corpusCommand';
import { corpusTools } from '../runtime';
import { confirmed, IncompleteError, MissingFlagError, UsageError, type Action, type Context, type Flags, type Step, type StepStatus } from '../step';
import { explainKey } from '../keyHelp';
import { checkBeforeDeploy } from '../untested';
import { deployTargets, runDeploy, secretsMismatch } from './deploy';

type Tools = Awaited<ReturnType<typeof corpusTools>>;
type Estimate = ReturnType<EvalsEntry['estimateGate']>;

/** What PostgREST and Postgres say when the migrations have not run. */
const NO_TABLES = /could not find the (table|function)|(relation|column) .* does not exist/i;
/** The same, as codes: PostgREST's "not in the schema cache" and Postgres's "undefined table". */
const NO_TABLES_CODES = ['PGRST205', '42P01'];
export const noTables = (error: unknown) => NO_TABLES_CODES.includes(String((error as { code?: unknown } | null)?.code)) || NO_TABLES.test(messageOf(error));

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const usd = (value: number) => `$${value.toFixed(2)}`;
const priced = ({ cases, upperBoundUsd }: GateEstimate) => `${cases} case(s), at most ${usd(upperBoundUsd)}`;
const positive = (raw: string) => (/^(\d+(\.\d*)?|\.\d+)$/.test(raw.trim()) && Number(raw) > 0 ? Number(raw) : undefined);

function projectOf(ctx: Context) {
  const { supabase } = readState(ctx.root);
  if (!supabase) throw new IncompleteError(`A release goes to your hosted Supabase project: run \`${portfolioCommand('supabase')}\` first. Nothing was published.`);
  return supabase;
}

/** The flags, checked by the corpus command's own parser. Nothing typed is repeated: it may be a pasted key. */
function readChoice(tools: Tools, flags: Flags): { evals?: EvalChoice; maxCostUsd?: number } {
  const argv = ['publish'];
  for (const name of ['evals', 'categories', 'max-cost']) if (typeof flags[name] === 'string') argv.push(`--${name}=${flags[name]}`);
  try {
    const parsed = tools.parseArgs(argv);
    if (parsed.command !== 'publish') throw new Error('not publish');
    return { ...(parsed.evals && { evals: parsed.evals }), ...(parsed.maxCostUsd !== undefined && { maxCostUsd: parsed.maxCostUsd }) };
  } catch {
    throw new UsageError(`--evals is all, none or pick; pick also takes --categories, a comma-separated list out of ${CATEGORIES.join(', ')}; --max-cost is a number of US dollars above 0. Nothing was done.`);
  }
}

/** The deploy hook rebuilds the site with what the secrets step put on Vercel. Refuses another project; else returns any warning. */
function checkRebuild(ctx: Context, ref: string): string | undefined {
  const state = readState(ctx.root);
  const mismatch = state.vercel && secretsMismatch(state);
  if (!mismatch) return undefined;
  const setFor = state.secrets?.setFor ?? state.secrets?.switching;
  const wrong = setFor ? [...(setFor.ref === ref ? [] : ['another Supabase project']), ...(setFor.projectId === state.vercel?.projectId ? [] : ['another Vercel project'])] : [];
  const fix = `Run \`${portfolioCommand('secrets')}\``;
  if (wrong.length > 0) {
    throw new IncompleteError(`The deploy hook would rebuild your site with settings made for ${wrong.join(' and ')}: ${mismatch}. ${fix} first. Nothing was published.`);
  }
  return `warning: ${mismatch}. The deploy hook rebuilds your site with what your Vercel project holds. ${fix} to make them agree.`;
}

/** The wizard releases before the first deploy, and it is Deploy that creates the tables. */
async function ensureTables(ctx: Context, db: CorpusDb, key: string): Promise<void> {
  const hasTables = async () => {
    try {
      await db.activeVersionId();
      return true;
    } catch (error) {
      if (noTables(error)) return false;
      throw new IncompleteError(`The hosted database could not be read: ${redact(messageOf(error), [key])}\nNothing was published.`);
    }
  };
  if (await hasTables()) return;
  ctx.log("The hosted database does not have this project's tables yet. The Deploy workflow creates them and deploys the chat function; with no corpus yet it skips the site build.");
  if (!ctx.interactive) {
    throw new IncompleteError(`Run \`${portfolioCommand('deploy', '--yes')}\` first (it ends by saying the site was not built, which is expected here), then release again. Nothing was published.`);
  }
  const { repo } = await deployTargets(ctx);
  await checkBeforeDeploy(ctx, 'Nothing was deployed or published.');
  if (!(await ctx.ui.confirm('Run the Deploy workflow now to create them? It changes your production project.', false))) throw new IncompleteError('Nothing was deployed or published.');
  await runDeploy(ctx, repo);
  if (!(await hasTables())) throw new IncompleteError('The tables are still not there after the Deploy run: open the run above and look at the step that applies the migrations. Nothing was published.');
}

/** Every choice is shown with its cases and highest cost before one is made. */
async function pickEvals(ctx: Context, estimate: Estimate, ownChecks: boolean): Promise<EvalChoice> {
  const categories = CATEGORIES.map((category) => ({ category, ...estimate.of([category]) })).filter((entry) => entry.cases > 0);
  const all = ownChecks ? `All: ${priced(estimate.of())}` : null;
  const none = `None: 0 cases, ${usd(0)}`;
  ctx.log('Evals are paid model calls that check your corpus before it goes live. The costs are upper bounds (every call at its worst case), each case runs 3 times, and a real run costs much less.');
  ctx.log(all ? `  ${all}` : '  All: not possible, because data/personal/checks has no eval cases of your own.');
  ctx.log(`  ${none}. Recorded as skipped, never as a pass.`);
  ctx.log('  Pick, by category:');
  for (const entry of categories) ctx.log(`    ${entry.category}: ${priced(entry)}`);

  const mode = await ctx.ui.select<EvalChoice['mode']>('Which evals before publishing?', [
    ...(all ? [{ value: 'all' as const, label: all }] : []),
    { value: 'pick', label: 'Pick categories: the cost is that of the set you pick' },
    { value: 'none', label: `${none}, recorded as skipped` },
  ]);
  if (mode !== 'pick') return { mode };
  const picked = await ctx.ui.multiselect('Which categories?', categories.map((entry) => ({ value: entry.category as string, label: `${entry.category}: ${priced(entry)}` })));
  ctx.log(`Picked ${picked.join(', ')}: ${priced(estimate.of(picked))}.`);
  return { mode: 'pick', categories: picked };
}

const PAST_LIMIT = 'the money already spent is spent and nothing is published';

/** Where the run stops. At a terminal, an upper bound above the usual limit is asked about, so a run is not cut half way unawares. */
async function costLimit(ctx: Context, estimate: Estimate, cost: GateEstimate, flagged: number | undefined): Promise<number> {
  const usual = estimate.maxCostUsd;
  if (flagged !== undefined || !ctx.interactive || cost.upperBoundUsd <= usual) return flagged ?? usual;
  for (;;) {
    const limit = positive(await ctx.ui.text(`The upper bound is above the usual limit of ${usd(usual)}. If real spend passes the limit, the run stops: ${PAST_LIMIT}. Stop above how many USD? (Enter: ${usual})`, String(usual)));
    if (limit !== undefined) return limit;
    ctx.log('That is not a number of US dollars above 0.');
  }
}

/** The evals' environment: a key is asked for only when neither the shell nor .env.local has one; memory only. */
async function evalEnv(ctx: Context, tools: Tools): Promise<NodeJS.ProcessEnv> {
  const env = tools.evalKeyEnv(ctx.root, ctx.env as NodeJS.ProcessEnv);
  for (const provider of new Set([tools.models.chat.provider, tools.models.judge.provider])) {
    const names = PROVIDER_KEY_NAMES[provider];
    if (env[names.eval]?.trim() || env[names.chat]?.trim()) continue;
    if (!ctx.interactive) {
      throw new UsageError(`no eval key for ${provider}: set ${names.eval} (or ${names.chat}) in your shell or in .env.local, or save one with \`${portfolioCommand('eval-key')}\`. Nothing was done.`);
    }
    explainKey(ctx, names.eval);
    const pasted = (await ctx.ui.password(`${names.eval}: paste a ${provider} key for this eval run (hidden; used for this run only and not saved. Settings, Eval key saves one)`)).trim();
    if (pasted === '') throw new IncompleteError('No eval key, so nothing was published. To publish without evals, choose None (recorded as skipped).');
    env[names.eval] = pasted;
  }
  return env;
}

const hasOwnChecks = (root: string) => {
  const dir = checksDir(layout(root).personal);
  return existsSync(dir) && readdirSync(dir).some((name) => name.endsWith('.yaml'));
};

function assertCorpusValid(root: string): void {
  const { errors } = checkContent(layout(root), { data: 'personal' });
  if (errors.length > 0) throw new IncompleteError(`content:check found problems, so nothing was published:\n${errors.map((error) => `  - ${forForker(error)}`).join('\n')}`);
}

async function release(ctx: Context, flags: Flags): Promise<void> {
  const project = projectOf(ctx);
  const corpus = corpusDir(layout(ctx.root).personal);
  if (!existsSync(corpus)) throw new IncompleteError(`A release publishes data/personal/corpus, which is missing: run \`${portfolioCommand('data')}\` first.`);
  const tools = await corpusTools(ctx);
  const wanted = readChoice(tools, flags);
  if (!ctx.interactive && !wanted.evals) throw new MissingFlagError('--evals all|none|pick', 'all and pick are paid model calls');

  const target = await resolveTarget('prod', { state: readState(ctx.root), supabase: ctx.supabase });
  ctx.log(target.label);
  const rebuildWarning = checkRebuild(ctx, project.ref);
  await ensureTables(ctx, ctx.corpusDb(target.url, target.serviceRoleKey), target.serviceRoleKey);
  assertCorpusValid(ctx.root);

  // with --evals none nothing of the evals is loaded, and no key is looked for
  let estimate: Estimate | undefined;
  if (wanted.evals?.mode !== 'none') estimate = (await ctx.loadEvals()).estimateGate({ docs: await parseCorpusDir(corpus) });
  const evals = wanted.evals ?? (await pickEvals(ctx, estimate!, hasOwnChecks(ctx.root)));
  try {
    tools.assertReleaseReady(layout(ctx.root), evals);
  } catch (error) {
    throw new IncompleteError(`${forForker(messageOf(error))}\nNothing was published.`);
  }

  let env: NodeJS.ProcessEnv = { ...ctx.env };
  let paid = 'with no evals (recorded as skipped)';
  const argv = ['publish', '--target', 'prod', '--evals', evals.mode, ...(evals.mode === 'pick' ? ['--categories', evals.categories.join(',')] : [])];
  if (evals.mode !== 'none') {
    const cost = estimate!.of(evals.mode === 'pick' ? evals.categories : undefined);
    const limit = await costLimit(ctx, estimate!, cost, wanted.maxCostUsd);
    const terms = `at most ${usd(cost.upperBoundUsd)}, and it stops above ${usd(limit)}; if real spend passes that, ${PAST_LIMIT}`;
    ctx.log(`This release runs ${cost.cases} eval case(s), 3 times each: ${terms}.`);
    paid = `runs ${cost.cases} paid eval case(s) (${terms})`;
    argv.push('--max-cost', String(limit));
    env = await evalEnv(ctx, tools);
  }

  const plan = `Publish data/personal/corpus to ${project.name} (${project.ref})? It writes a new version there, ${paid}, then shows what is untested before it goes live and rebuilds your site.`;
  if (rebuildWarning) ctx.log(rebuildWarning);
  if (flags['yes'] === true) ctx.log(plan);
  try {
    if (!(await confirmed(ctx, flags, plan, false))) throw new IncompleteError('Nothing was published.');
    // with --yes the corpus command asks nothing; without it, it asks again after its warnings
    const code = await runCorpusCommand(ctx, tools, [...argv, ...(flags['yes'] === true ? ['--yes'] : [])], env);
    if (code !== 0) throw new IncompleteError('Nothing was published: see above.');
  } catch (error) {
    if (error instanceof Error) error.message = redact(error.message, keysIn(env));
    throw error;
  }
}

export const releaseStep: Step = {
  id: 'release',
  title: 'Release your corpus',
  options: { evals: { type: 'string' }, categories: { type: 'string' }, 'max-cost': { type: 'string' } },

  async detect(ctx): Promise<StepStatus> {
    const state = readState(ctx.root);
    if (!state.supabase) return 'todo';
    const target = await resolveTarget('prod', { state, supabase: ctx.supabase });
    try {
      return (await ctx.corpusDb(target.url, target.serviceRoleKey).activeVersionId()) === null ? 'todo' : 'done';
    } catch (error) {
      if (noTables(error)) return 'todo';
      // eslint-disable-next-line preserve-caught-error -- no cause: the original may carry the key
      throw new Error(`The hosted database could not be read: ${redact(messageOf(error), [target.serviceRoleKey])}`);
    }
  },

  run: release,
};

/** Version ids are the database's; anything else is refused before it reaches a command line parser. */
const VERSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

async function rollback(ctx: Context, flags: Flags): Promise<void> {
  const project = projectOf(ctx);
  let version = typeof flags['version'] === 'string' ? flags['version'] : undefined;
  if (version !== undefined && !VERSION_ID.test(version)) throw new UsageError('--version is the id of a corpus version, as this command lists them. Nothing was done.');
  if (version !== undefined && !ctx.interactive && flags['yes'] !== true) throw new MissingFlagError('--yes', 'needed to confirm the roll back');
  const rebuildWarning = checkRebuild(ctx, project.ref);
  const tools = await corpusTools(ctx);

  if (version === undefined) {
    const target = await resolveTarget('prod', { state: readState(ctx.root), supabase: ctx.supabase });
    ctx.log(target.label);
    const listed = await ctx.corpusDb(target.url, target.serviceRoleKey).listVersions().catch((error: unknown) => {
      throw new IncompleteError(`The versions could not be listed: ${redact(messageOf(error), [target.serviceRoleKey])}`);
    });
    // a draft cannot go live, and the active one already is
    const earlier = listed.filter((entry) => entry.status === 'archived' || entry.status === 'ready');
    if (earlier.length === 0) throw new IncompleteError('There is no earlier version to roll back to.');
    const options = earlier.map((entry) => ({ value: entry.id, label: `${entry.createdAt.slice(0, 16)} ${entry.status} ${entry.note ?? ''} (evals: ${entry.evalMode ?? 'unknown'})` }));
    if (!ctx.interactive) {
      for (const option of options) ctx.log(`  ${option.value}  ${option.label}`);
      throw new MissingFlagError('--version <id>', 'pick one of the versions above, with --yes');
    }
    const picked = await ctx.ui.select('Roll back to which version?', [...options, { value: 'back', label: 'Back' }]);
    if (picked === 'back') return;
    version = picked;
  }

  if (rebuildWarning) ctx.log(rebuildWarning);
  // `activate` is the roll back: it shows what is untested about that version, asks, and rebuilds the site
  await runCorpusCommand(ctx, tools, ['activate', version, '--target', 'prod', ...(flags['yes'] === true ? ['--yes'] : [])], { ...ctx.env });
}

export const rollbackAction: Action = { id: 'rollback', title: 'Roll back the corpus', options: { version: { type: 'string' } }, run: rollback };
