import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs as parseNodeArgs, parseEnv } from 'node:util';
import { LAYOUT, PERSONAL_HINT, checkContent, corpusDir } from '@portfolio/content-tools';
import { CATEGORIES } from '@portfolio/content-tools/cases';
import { CHAT_CONFIG } from '@portfolio/shared/chat';
import type { CorpusDoc } from '@portfolio/shared';
import { createGithub, type CiState, type Github } from '@portfolio/platform-tools/github';
import { runProcess, workspaceRoot } from '@portfolio/platform-tools/run';
import { readState, type State } from '@portfolio/platform-tools/state';
import { compareWithMain } from '@portfolio/platform-tools/shipped';
import { createSupabase } from '@portfolio/platform-tools/supabase';
import { createVercel, type Vercel } from '@portfolio/platform-tools/vercel';
import { activateVersion } from './activate';
import { createSupabaseCorpusDb, type CorpusDb } from './db';
import { DEPLOY_HOOK_NAME, DeployHookError, triggerDeployHook } from './deployHook';
import { guardEvalProcess } from './evalGuard';
import { PROVIDER_KEY_NAMES } from './evalKeys';
import { exportCorpus } from './export';
import { checkFingerprint } from './fingerprint';
import { assessMaintenance, runMaintenance } from './maintenance';
import type { RecheckCommand } from './fingerprint';
import { assertImportAllowed, importCorpus } from './import';
import { publishCorpus } from './publish';
import { RELEASE_COMMAND_URL, activateReady, evaluateDraft, parseReleaseArgs } from './release';
import type { ReviewAssistant } from './review';
import type { EvalChoice, EvalSelection, GateReport, ReleaseArgs, ReleaseCommand } from './release';
import { resolveTarget, type Target, type TargetDeps, type TargetKind } from './target';
import { warnBeforeActivate, warnBeforeRecheck, warnBeforeRelease } from './warnings';

const USAGE = `usage:
  pnpm corpus publish --target local|prod --evals all|none|pick [--categories a,b] [--max-cost <usd>] [--yes]
      (import data/personal/corpus, run the chosen evals, show what is untested, confirm, activate, rebuild the site)
  pnpm corpus import [<dir>] --target local|prod [--note "text"] [--yes]   (no <dir>: data/personal/corpus)
  pnpm corpus export <versionId> <outDir> --target local|prod
  pnpm corpus release <draftId> --target local|prod [--evals all|none|pick] [--categories a,b] [--model <id>] [--max-cost <usd>] [--yes]
      (default --evals all; on a pass or a skip: ready -> active -> deploy hook)
  pnpm corpus activate <versionId> --target local|prod [--yes]   (also the rollback; re-runnable; then rebuilds the site)
  pnpm corpus recheck --target local|prod [--max-cost <usd>] [--yes]   (after a prompt/config/model change: full eval on the ACTIVE corpus)
  pnpm corpus fingerprint-check --target local|prod   (free: exits 1 unless the active version has a full eval for today's prompt, config and model)
  pnpm corpus maintenance      (CI cron, reads SUPABASE_URL: purge old chats, settle stale reservations; fails when no version is active)
  pnpm corpus active-version   (CI, reads SUPABASE_URL: prints the active version id, exit 3 when there is none)
  Evals are paid. The chat and the judge provider of content/assistant/model.yaml each need <PROVIDER>_EVAL_API_KEY, else <PROVIDER>_API_KEY.
  Categories: ${CATEGORIES.join(', ')}.`;

export class CliUsageError extends Error {
  constructor(problem: string) {
    super(`${problem}\n${USAGE}`);
    this.name = 'CliUsageError';
  }
}

type TargetFlags = { target?: TargetKind; yes?: boolean };

export type Command = TargetFlags &
  (
    | { command: 'import'; dir: string | null; note: string }
    | { command: 'export'; versionId: string; outDir: string }
    | { command: 'activate'; versionId: string }
    | { command: 'publish'; evals?: EvalChoice; maxCostUsd: number | undefined }
    | { command: 'recheck'; maxCostUsd: number | undefined }
    | { command: 'fingerprint-check' }
    | { command: 'maintenance' }
    | { command: 'active-version' }
    | (ReleaseArgs & { evals?: EvalChoice })
  );

/** Which commands each flag belongs to. */
const FLAG_COMMANDS: Record<string, readonly string[]> = {
  note: ['import'],
  model: ['release'],
  'max-cost': ['release', 'publish', 'recheck'],
  evals: ['release', 'publish'],
  categories: ['release', 'publish'],
  target: ['import', 'export', 'release', 'activate', 'publish', 'recheck', 'fingerprint-check'],
  yes: ['import', 'release', 'activate', 'publish', 'recheck'],
};

const COMMANDS = ['import', 'export', 'activate', 'release', 'publish', 'recheck', 'fingerprint-check', 'maintenance', 'active-version'];

export function parseEvalChoice(evals: string, categories: string | undefined): EvalChoice {
  if (evals !== 'all' && evals !== 'none' && evals !== 'pick') throw new CliUsageError('--evals must be all, none or pick');
  if (evals !== 'pick') {
    if (categories !== undefined) throw new CliUsageError('--categories only applies to --evals pick');
    return { mode: evals };
  }
  const picked = [...new Set((categories ?? '').split(',').map((c) => c.trim()).filter(Boolean))];
  if (picked.length === 0) throw new CliUsageError(`--evals pick needs --categories (${CATEGORIES.join(', ')})`);
  const unknown = picked.filter((c) => !(CATEGORIES as readonly string[]).includes(c));
  if (unknown.length > 0) throw new CliUsageError(`unknown categor(y|ies): ${unknown.join(', ')} (use ${CATEGORIES.join(', ')})`);
  return { mode: 'pick', categories: picked };
}

export function parseArgs(argv: string[]): Command {
  let parsed;
  try {
    parsed = parseNodeArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: { note: { type: 'string' }, model: { type: 'string' }, 'max-cost': { type: 'string' }, target: { type: 'string' }, yes: { type: 'boolean' }, evals: { type: 'string' }, categories: { type: 'string' } },
    });
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }
  const [command, ...rest] = parsed.positionals;
  if (command === undefined) throw new CliUsageError('missing command');
  if (!COMMANDS.includes(command)) throw new CliUsageError(`unknown command '${command}'`);
  for (const flag of Object.keys(parsed.values)) {
    const allowed = FLAG_COMMANDS[flag] ?? [];
    if (!allowed.includes(command)) throw new CliUsageError(`--${flag} only applies to ${allowed.join(', ')}`);
  }
  const { note, model, target, yes, categories } = parsed.values;
  const maxCost = parsed.values['max-cost'];
  if (target !== undefined && target !== 'local' && target !== 'prod') throw new CliUsageError('--target must be local or prod');
  if (categories !== undefined && parsed.values.evals === undefined) throw new CliUsageError('--categories only applies to --evals pick');
  const evals = parsed.values.evals === undefined ? undefined : parseEvalChoice(parsed.values.evals, categories);
  const flags: TargetFlags = { ...(target && { target }), ...(yes && { yes }) };
  const only = (count: number, what: string) => {
    if (rest.length !== count) throw new CliUsageError(`${command} takes ${what}`);
  };

  switch (command) {
    case 'import':
      if (rest.length > 1) throw new CliUsageError('import takes at most one <dir>');
      return { command, dir: rest[0] ?? null, note: note ?? '', ...flags };
    case 'export':
      only(2, '<versionId> and <outDir>');
      return { command, versionId: rest[0] as string, outDir: rest[1] as string, ...flags };
    case 'activate':
      only(1, 'exactly one <versionId>');
      return { command, versionId: rest[0] as string, ...flags };
    case 'release':
      try {
        return { ...parseReleaseArgs(rest, { model, 'max-cost': maxCost }), ...flags, ...(evals && { evals }) };
      } catch (error) {
        throw new CliUsageError(error instanceof Error ? error.message : String(error));
      }
    case 'publish':
      only(0, 'no arguments');
      return { command, maxCostUsd: parseMaxCost(maxCost), ...flags, ...(evals && { evals }) };
    case 'recheck':
      only(0, 'no arguments');
      return { command, maxCostUsd: parseMaxCost(maxCost), ...flags };
    default:
      only(0, 'no arguments');
      return { command: command as 'fingerprint-check' | 'maintenance' | 'active-version', ...flags };
  }
}

function parseMaxCost(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(value) || value <= 0) throw new CliUsageError('--max-cost must be a positive number of dollars');
  return value;
}

/** The directory `import` reads: the one given, else the owner's data/personal/corpus, which must exist. */
export function resolveImportDir(dir: string | null, personal: string = corpusDir(LAYOUT.personal)): string {
  if (dir !== null) return dir;
  if (!existsSync(personal)) throw new Error(`no <dir> given and ${personal} does not exist. ${PERSONAL_HINT}`);
  return personal;
}

/** What a release needs from data/personal: the corpus always, eval cases as far as the chosen evals use them. */
export function assertReleaseReady(layout: typeof LAYOUT = LAYOUT, evals: EvalChoice = { mode: 'all' }): void {
  const { errors } = checkContent(layout, { data: 'personal', release: evals.mode === 'all', ...(evals.mode === 'pick' && { categories: evals.categories }) });
  if (errors.length > 0) throw new Error(`pnpm content:check --release failed (${errors.length} problem${errors.length === 1 ? '' : 's'}):\n${errors.map((e) => `  - ${e}`).join('\n')}`);
}

/** Reads the connection settings from the environment (CI only). Error messages name variables, never values. */
export function readConfig(env: NodeJS.ProcessEnv): { url: string; serviceRoleKey: string } {
  const url = env['SUPABASE_URL'];
  const serviceRoleKey = env['SUPABASE_SERVICE_ROLE_KEY'];
  const missing = [url ? '' : 'SUPABASE_URL', serviceRoleKey ? '' : 'SUPABASE_SERVICE_ROLE_KEY'].filter(Boolean);
  if (!url || !serviceRoleKey) throw new Error(`missing environment variable(s): ${missing.join(', ')}`);
  return { url, serviceRoleKey };
}

type Gate = {
  selection: EvalSelection;
  run: (docs: CorpusDoc[], contentHash: string) => Promise<GateReport>;
  format: (report: GateReport) => string;
};

export type GateEstimate = { cases: number; upperBoundUsd: number };

/** What @portfolio/evals provides. It depends on this package, so it is loaded by file location, on demand. */
export type EvalsEntry = {
  /** What each choice would cost, without a key or a call; `of()` is every case. */
  estimateGate: (o: { docs: CorpusDoc[] }) => { maxCostUsd: number; of(categories?: readonly string[]): GateEstimate };
  /** Every eval case a run on the live corpus would use, without a key or a call. */
  listCases: () => Array<{ id: string; category: string }>;
  /** The helper of the review loop, on the judge's model and key. */
  reviewAssistant: (o: { env: NodeJS.ProcessEnv }) => ReviewAssistant;
  createGate: (o: { env: NodeJS.ProcessEnv; choice: Exclude<EvalChoice, { mode: 'none' }>; model: ReleaseArgs['model']; maxCostUsd: number | undefined }) => Promise<Gate>;
  releaseCommand: ReleaseCommand;
  recheckCommand: RecheckCommand;
};

export type RunDeps = {
  env: NodeJS.ProcessEnv;
  log: (message: string) => void;
  /** A person is at the terminal, so a missing choice is asked for. */
  interactive: boolean;
  ask: (question: string) => Promise<string>;
  state: () => State;
  supabase: TargetDeps['supabase'];
  vercel: Pick<Vercel, 'deployHookUrl'>;
  github: Pick<Github, 'mainTipCi'>;
  /** What the warnings say about GitHub's main against this clone (`compareWithMain`). */
  mainWarnings: () => Promise<string[]>;
  makeDb: (url: string, serviceRoleKey: string) => CorpusDb;
  triggerHook: (url: string | null) => Promise<void>;
  loadEvals: () => Promise<EvalsEntry>;
  /** `pnpm content:check --release` for data/personal. */
  checkContent?: (evals: EvalChoice) => void;
  importDir?: (dir: string | null) => string;
};

const yes = (answer: string) => /^y(es)?$/i.test(answer.trim());

async function targetKind(args: Command, deps: RunDeps): Promise<TargetKind> {
  if (args.target !== undefined) return args.target;
  if (deps.interactive) {
    const answer = (await deps.ask('Target: the local stack or your hosted project? [local/prod] ')).trim();
    if (answer === 'local' || answer === 'prod') return answer;
  }
  throw new CliUsageError('--target local|prod is required');
}

/** Resolves the target, prints it, and for a write makes sure it can be confirmed (before any database call). */
async function openTarget(args: Command, deps: RunDeps, write: boolean): Promise<Target> {
  const target = await resolveTarget(await targetKind(args, deps), { state: deps.state(), supabase: deps.supabase });
  deps.log(target.label);
  if (write && !args.yes && !deps.interactive) throw new CliUsageError('this writes to the database above: pass --yes to confirm it');
  return target;
}

async function confirm(args: Command, deps: RunDeps, question: string): Promise<boolean> {
  return args.yes === true || yes(await deps.ask(`${question} [y/N] `));
}

/** Rebuilds the production site through the project's deploy hook; the local target has no site to rebuild. */
function siteHook(target: Target, deps: RunDeps): (() => Promise<void>) | null {
  if (target.kind === 'local') return null;
  return async () => {
    const project = deps.state().vercel;
    let url: string | null = null;
    if (project !== undefined) {
      try {
        url = await deps.vercel.deployHookUrl(project, DEPLOY_HOOK_NAME, 'main');
      } catch {
        // the CLI's own message may carry the hook URL: not passed on
        throw new DeployHookError('could not read the deploy hook from Vercel (is `pnpm vercel login` done?)');
      }
    }
    await deps.triggerHook(url);
  };
}

/** What is asked about main, only when a site rebuild from it follows (the prod target): its CI, and its files. */
function siteChecks(target: Target, deps: RunDeps): { ci?: () => Promise<CiState>; main?: () => Promise<string[]> } {
  if (target.kind === 'local') return {};
  return {
    main: deps.mainWarnings,
    ci: async () => {
      const repo = deps.state().github?.repo;
      if (repo === undefined) throw new Error('no repo picked yet');
      return deps.github.mainTipCi(repo);
    },
  };
}

async function askEvals(args: { evals?: EvalChoice }, deps: RunDeps): Promise<EvalChoice> {
  if (args.evals !== undefined) return args.evals;
  if (!deps.interactive) throw new CliUsageError('--evals all|none|pick is required (all and pick are paid model calls)');
  const mode = (await deps.ask('Evals before publishing? all (paid) / pick (paid) / none [all/pick/none] ')).trim();
  return parseEvalChoice(mode, mode === 'pick' ? await deps.ask(`Categories, comma separated (${CATEGORIES.join(', ')}): `) : undefined);
}

function assertRepoCheckout(command: string): void {
  if (!existsSync(fileURLToPath(RELEASE_COMMAND_URL))) throw new Error(`${command} needs the monorepo checkout: evals/src/release-command.ts not found`);
}

/** Runs one command; returns the exit code. */
export async function runCorpus(args: Command, deps: RunDeps): Promise<number> {
  const open = async (write: boolean) => {
    const target = await openTarget(args, deps, write);
    return { target, db: () => deps.makeDb(target.url, target.serviceRoleKey) };
  };
  const confirmOrStop = async (target: Target, effect = '') => {
    if (!(await confirm(args, deps, `Write to this database (${target.kind})?${effect}`))) throw new Error('cancelled: nothing was changed');
  };
  const checkReady = deps.checkContent ?? ((evals: EvalChoice) => assertReleaseReady(LAYOUT, evals));
  const importDirOf = deps.importDir ?? resolveImportDir;

  switch (args.command) {
    case 'maintenance': {
      const config = readConfig(deps.env);
      const result = await runMaintenance(config.url, config.serviceRoleKey);
      deps.log(JSON.stringify(result));
      const { errors, warnings } = assessMaintenance(result);
      for (const w of warnings) deps.log(`::warning::${w}`);
      for (const e of errors) deps.log(`::error::${e}`);
      return errors.length > 0 ? 1 : 0;
    }
    case 'active-version': {
      const config = readConfig(deps.env);
      const id = await deps.makeDb(config.url, config.serviceRoleKey).activeVersionId();
      deps.log(id ?? 'no active corpus version');
      return id === null ? 3 : 0;
    }
    case 'fingerprint-check': {
      const { target, db } = await open(false);
      const result = await checkFingerprint(db(), target.kind);
      deps.log(result.ok ? 'eval fingerprint is current: the active version has a full passing eval for this prompt, config and model' : `eval fingerprint check failed: ${result.reason}`);
      return result.ok ? 0 : 1;
    }
    case 'export': {
      const { db } = await open(false);
      await exportCorpus(args.versionId, db(), args.outDir);
      deps.log(`exported version ${args.versionId} to ${args.outDir}`);
      return 0;
    }
    case 'import': {
      const dir = importDirOf(args.dir);
      const { target, db } = await open(true);
      await confirmOrStop(target);
      const note = args.note || `imported from ${basename(resolve(dir))}`;
      const { versionId, contentHash } = await importCorpus(dir, db(), note, (docs) => assertImportAllowed(dir, docs, target.url));
      deps.log(`imported ${dir} as draft version ${versionId}\ncontent_hash ${contentHash}`);
      return 0;
    }
    case 'activate': {
      const { target, db } = await open(true);
      const database = db();
      await warnBeforeActivate(database, args.versionId, { ...siteChecks(target, deps), log: deps.log });
      // `activate` is also the roll back: what it does to the site is said whether or not it asks
      const effect = target.kind === 'prod' ? 'It makes this version live and rebuilds your production site.' : '';
      if (effect && args.yes) deps.log(effect);
      await confirmOrStop(target, effect && ` ${effect}`);
      const hook = siteHook(target, deps);
      // the database decides whether this version may become active
      await activateVersion(args.versionId, database, hook ?? (async () => deps.log('local target: no site rebuild')), deps.log);
      return 0;
    }
    case 'release': {
      const evals = args.evals ?? ({ mode: 'all' } as const);
      checkReady(evals);
      const { target, db } = await open(true);
      const database = db();
      await warnBeforeRelease(await database.getActive(), evals, { ...siteChecks(target, deps), log: deps.log });
      await confirmOrStop(target);
      const hook = siteHook(target, deps) ?? (async () => deps.log('local target: no site rebuild'));
      if (evals.mode === 'none') {
        await evaluateDraft(args.draftId, { db: database, target: target.kind, evals, runEvals: () => Promise.reject(new Error('unused')), log: deps.log });
        await activateReady(args.draftId, { db: database, target: target.kind, hook, log: deps.log }, 'skipped');
        return 0;
      }
      assertRepoCheckout('release');
      const { releaseCommand } = await deps.loadEvals();
      const { pass } = await releaseCommand({ args: { ...args, evals }, target: target.kind, db: database, hook, env: deps.env });
      return pass ? 0 : 1;
    }
    case 'recheck': {
      const { target, db } = await open(true);
      await warnBeforeRecheck({ ...(target.kind === 'prod' && { main: deps.mainWarnings }), log: deps.log });
      await confirmOrStop(target);
      assertRepoCheckout('recheck');
      const { recheckCommand } = await deps.loadEvals();
      const { pass } = await recheckCommand({ maxCostUsd: args.maxCostUsd, target: target.kind, db: db(), env: deps.env });
      return pass ? 0 : 1;
    }
    case 'publish': {
      const evals = await askEvals(args, deps);
      checkReady(evals);
      const dir = importDirOf(null);
      const { target, db } = await open(true);
      let gate: Gate | null = null;
      if (evals.mode !== 'none') {
        assertRepoCheckout('publish');
        // needs the eval key and the cases: checked before anything is written
        gate = await (await deps.loadEvals()).createGate({ env: deps.env, choice: evals, model: CHAT_CONFIG.model, maxCostUsd: args.maxCostUsd });
      }
      const hook = siteHook(target, deps);
      const { published } = await publishCorpus({
        db: db(),
        dir,
        note: `published from ${basename(resolve(dir, '..'))}/${basename(dir)}`,
        target: target.kind,
        targetUrl: target.url,
        evals: gate?.selection ?? { mode: 'none' },
        ...(gate && { runEvals: gate.run, onReport: (report: GateReport) => deps.log(gate.format(report)) }),
        ...siteChecks(target, deps),
        confirm: () => confirm(args, deps, 'Publish this corpus?'),
        hook,
        log: deps.log,
      });
      return published ? 0 : 1;
    }
  }
}

// every name the evals may read: each provider's eval key, else its chat key
const EVAL_KEY_NAMES = Object.values(PROVIDER_KEY_NAMES).flatMap((names) => [names.eval, names.chat]);

/** All that `.env.local` may give this CLI: never a database, and never over a value the process already has. */
export function loadEvalKeys(root: string, env: NodeJS.ProcessEnv): void {
  const file = join(root, '.env.local');
  if (!existsSync(file)) return;
  const values = parseEnv(readFileSync(file, 'utf8'));
  for (const name of EVAL_KEY_NAMES) if (env[name] === undefined && values[name] !== undefined) env[name] = values[name];
}

/** What the evals get: a copy with those keys, so gh, supabase, vercel and git never inherit one from the file. */
export function evalKeyEnv(root: string, from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...from };
  loadEvalKeys(root, env);
  return env;
}

/** The evals, loaded on demand; from then on an unhandled error prints only its class name. */
export async function loadEvalsEntry(guard: () => void = guardEvalProcess): Promise<EvalsEntry> {
  guard();
  return (await import(RELEASE_COMMAND_URL.href)) as EvalsEntry;
}

export async function main(argv: string[], { run = runCorpus, root = workspaceRoot() }: { run?: typeof runCorpus; root?: string } = {}): Promise<void> {
  const args = parseArgs(argv);
  const env = evalKeyEnv(root);
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  process.exitCode = await run(args, {
    env,
    log: (message) => console.log(message),
    interactive,
    ask: async (question) => {
      if (!interactive) return '';
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await terminal.question(question);
      } finally {
        terminal.close();
      }
    },
    state: () => readState(root),
    supabase: createSupabase(),
    vercel: createVercel(),
    github: createGithub(),
    mainWarnings: async () => (await compareWithMain((args, opts) => runProcess('git', args, { cwd: root, ...opts }, 'git'), readState(root).github?.repo)).warnings,
    makeDb: createSupabaseCorpusDb,
    triggerHook: (url) => triggerDeployHook(url),
    loadEvals: () => loadEvalsEntry(),
  });
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = error instanceof CliUsageError ? 2 : 1;
  });
}
