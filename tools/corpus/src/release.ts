import type { CorpusDoc } from '@portfolio/shared';
import { CHAT_CONFIG, evalFingerprint } from '@portfolio/shared/chat';
import { activateVersion } from './activate';
import type { CorpusDb, EvalMode } from './db';
import { DeployHookError } from './deployHook';
import type { TargetKind } from './target';

/**
 * The part of an eval report the release gate reads (the full type is `EvalReport` in `@portfolio/evals`; this package
 * cannot import it: `evals` already depends on this one). `releaseDraft` is generic, so the caller's own report type
 * flows through unchanged.
 */
export type GateReport = {
  pass: boolean;
  model: string;
  judgeModel: string;
  /** The chat provider of `model`; absent on reports stored before it was recorded, like `citationRate`. */
  provider?: string;
  /** `cited` of the `expected` answers (every run of a case that must cite); stored with the report. */
  citationRate?: { cited: number; expected: number };
  contentHashOrFixture: string;
  today: string;
  corpusTokens: number;
  corpusTokensMethod?: string;
  costUsd: number;
  costComplete: boolean;
  unpricedCalls?: number;
  repeats: number;
  casesRun: number;
  casesTotal: number;
  partial: boolean;
  aborted?: boolean;
  abortReason?: string;
  cases: Array<{ id: string; category: string; critical: boolean; passed: number; runs: number; pass: boolean }>;
  results: Array<{ id: string; run: number; pass: boolean; failures: string[]; answer: string; judge: string }>;
};

/** What the user chose to check before a release (spec 7.5). */
export type EvalChoice = { mode: 'all' } | { mode: 'pick'; categories: readonly string[] } | { mode: 'none' };

/** A choice with the cases it selects, as the gate that runs it reports them. */
export type EvalSelection = { mode: 'all' } | { mode: 'pick'; categories: readonly string[]; caseIds: readonly string[] } | { mode: 'none' };

/** The mode the database records for a choice. A pick is never full: without checks of your own, "every case" is only the generic ones. */
export function recordedMode({ mode }: Pick<EvalChoice, 'mode'>): EvalMode {
  if (mode === 'none') return 'skipped';
  return mode === 'all' ? 'full' : 'partial';
}

/** D19: the release gate is three runs per case (`@portfolio/evals` imports this one). */
export const GATE_REPEATS = 3;

/** The evals-side entry of `pnpm corpus release` (it cannot be a package import: `evals` depends on this package). Pinned by a test. */
export const RELEASE_COMMAND_URL = new URL('../../../evals/src/release-command.ts', import.meta.url);
const FAILURE_MAX = 300;
const ANSWER_MAX = 500;

export const caseIds = (report: GateReport): string[] => report.cases.map((c) => c.id);

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}...` : text);

/**
 * The report that is stored in `corpus_versions.eval_report`: small enough to read and to keep per version
 * (a full 30 case x 3 run report with answers is hundreds of KB). Every run keeps `{ id, run, pass, failures }` with
 * each failure clipped (omitted when empty); only FAILING runs keep `answer` (clipped) and `judge`. Answers can quote corpus text, so
 * passing answers are not stored at all.
 */
export function trimReport(report: GateReport): Record<string, unknown> {
  const { results, ...rest } = report;
  return {
    ...rest,
    ...(rest.abortReason !== undefined && { abortReason: clip(rest.abortReason, FAILURE_MAX) }),
    results: results.map((r) => {
      // A run without failures omits the empty array: 90 of them are about 1 KB of the 10 KB budget.
      const base = { id: r.id, run: r.run, pass: r.pass, ...(r.failures.length > 0 && { failures: r.failures.map((f) => clip(f, FAILURE_MAX)) }) };
      return r.pass ? base : { ...base, answer: clip(r.answer, ANSWER_MAX), judge: clip(r.judge, FAILURE_MAX) };
    }),
  };
}

/**
 * Why a report that claims `pass` cannot be trusted for the gate, or null when it is a complete D19 run on this content.
 * The headline counts and the arrays must agree: a report with the right numbers but no (or invented) results is refused.
 */
function untrustworthy(report: GateReport, hash: string, selection: EvalSelection): string | null {
  const picked = selection.mode === 'pick' ? selection.caseIds : null;
  if (report.contentHashOrFixture !== hash) return 'the report was not run on this draft content (its label differs from the draft content_hash)';
  if (report.model !== CHAT_CONFIG.model) return `the report was run on ${clip(report.model, 60)}, not the production chat model ${CHAT_CONFIG.model}`;
  if (picked === null && report.partial) return 'the run is partial (not every case, or fewer than 3 repeats)';
  if (picked !== null && (report.casesRun !== picked.length || [...report.cases.map((c) => c.id)].sort().join() !== [...picked].sort().join())) return 'the run did not cover exactly the picked cases';
  if (report.aborted === true) return `the run was aborted${report.abortReason !== undefined ? `: ${clip(report.abortReason, FAILURE_MAX)}` : ''}`;
  if (!report.costComplete) return 'the cost is incomplete (a call had unknown usage)';
  if (report.repeats !== GATE_REPEATS) return `repeats is ${report.repeats}, the gate needs ${GATE_REPEATS}`;
  if (report.casesRun === 0 || (picked === null && report.casesRun !== report.casesTotal)) return `only ${report.casesRun} of ${report.casesTotal} cases ran`;

  const expected = picked === null ? report.casesTotal : picked.length;
  if (report.cases.length !== expected) return `the report lists ${report.cases.length} cases, but casesTotal is ${expected}`;
  if (report.results.length !== expected * GATE_REPEATS) return `the report has ${report.results.length} results, expected ${expected * GATE_REPEATS} (${expected} cases x ${GATE_REPEATS} runs)`;
  const ids = new Set(report.cases.map((c) => c.id));
  if (ids.size !== report.cases.length) return 'the report lists a case id more than once';
  const failed = report.cases.find((c) => !c.pass);
  if (failed !== undefined) return `case ${failed.id} did not pass, yet the report says pass`;
  const short = report.cases.find((c) => c.runs !== GATE_REPEATS);
  if (short !== undefined) return `case ${short.id} has ${short.runs} runs, the gate needs ${GATE_REPEATS}`;
  const seen = new Set<string>();
  for (const r of report.results) {
    if (!ids.has(r.id)) return `a result belongs to an unknown case (${clip(r.id, 60)})`;
    if (!Number.isInteger(r.run) || r.run < 1 || r.run > GATE_REPEATS) return `case ${r.id} has a run number outside 1..${GATE_REPEATS}`;
    const key = `${r.id}#${r.run}`;
    if (seen.has(key)) return `case ${r.id} run ${r.run} appears more than once (each case and run must appear exactly once)`;
    seen.add(key);
    if (r.failures.some((f) => f.startsWith('not run:'))) return `case ${r.id} run ${r.run} was not run`;
  }
  return null;
}

/**
 * The shared "does this eval count" rule of `release` and `recheck`: null when the report is a trustworthy full pass,
 * else the report with `pass` forced to false, after logging why nothing was changed. With `callerPrints` the caller
 * shows the full table (failures included), so the per-run failures are not repeated here.
 */
export function refuseUnlessTrusted<R extends GateReport>(evaluated: R, hash: string, command: string, log: (message: string) => void, callerPrints: boolean, selection: EvalSelection = { mode: 'all' }): R | null {
  const problem = evaluated.pass ? untrustworthy(evaluated, hash, selection) : null;
  if (evaluated.pass && problem === null) return null;
  const report = evaluated.pass ? { ...evaluated, pass: false } : evaluated;
  if (problem !== null) log(`${command} refused: ${problem}. Nothing was changed.`);
  else log(`${command} refused: the eval failed${report.aborted === true && report.abortReason !== undefined ? ` (aborted: ${clip(report.abortReason, FAILURE_MAX)})` : ''}. Nothing was changed.`);
  const failed = report.cases.filter((c) => !c.pass).map((c) => c.id);
  if (failed.length > 0) log(`failing cases: ${failed.join(', ')}`);
  if (!callerPrints) for (const r of report.results) for (const f of r.failures) log(`  ${r.id} run ${r.run}: ${clip(f, FAILURE_MAX)}`);
  return report;
}

type EvaluateDeps<R extends GateReport> = {
  db: CorpusDb;
  /** Named in the commands the messages suggest. */
  target: TargetKind;
  /** Default: every case. */
  evals?: EvalSelection;
  /** Runs the D19 eval against these documents; `contentHash` is the draft's `content_hash` (the report label). */
  runEvals: (docs: CorpusDoc[], contentHash: string) => Promise<R>;
  /** Called with the report as soon as the evals finish, before any database change. */
  onReport?: (report: R) => void;
  log?: (message: string) => void;
};

/**
 * Evaluates a draft in the chosen mode and records the result, which makes it ready (it is not activated). A skip is
 * recorded as skipped without running anything. A run that fails or cannot be trusted records NOTHING; the report comes
 * back with `pass` forced to false.
 *
 * The database is the gate: it refuses a stale `content_hash`; this function re-reads before recording so a draft edited
 * during the run gives a clear message. `content_hash` always comes from the database (a trigger computes it).
 */
export async function evaluateDraft<R extends GateReport>(versionId: string, deps: EvaluateDeps<R>): Promise<{ pass: boolean; report: R | null }> {
  const { db, target, evals = { mode: 'all' }, runEvals, onReport, log = console.log } = deps;

  const before = await db.getVersion(versionId);
  if (before.status === 'ready') {
    throw new Error(`corpus version ${versionId} is already ready (its eval result is recorded): run \`pnpm corpus activate ${versionId} --target ${target}\` instead`);
  }
  if (before.status !== 'draft') throw new Error(`corpus version ${versionId} is ${before.status}; only a draft can be released`);
  const hash = before.content_hash;
  if (hash === null) throw new Error(`corpus version ${versionId} has no documents (empty draft): import a corpus first`);

  if (evals.mode === 'none') {
    await db.recordEvalSkip(versionId, hash);
    log(`evals skipped: version ${versionId} is ready, recorded as skipped (not as a pass)`);
    return { pass: true, report: null };
  }

  const docs = await db.getDocs(versionId);
  // An edit between the first read and the documents would otherwise be evaluated and recorded under the old hash.
  const loaded = await db.getVersion(versionId);
  if (loaded.status !== 'draft' || loaded.content_hash !== hash) {
    throw new Error(`corpus version ${versionId} changed while loading its documents (it is ${loaded.status}); nothing was evaluated, recorded or activated`);
  }
  const evaluated = await runEvals(docs, hash);
  onReport?.(evaluated);

  const refused = refuseUnlessTrusted(evaluated, hash, 'release', log, onReport !== undefined, evals);
  if (refused !== null) return { pass: false, report: refused };

  // The draft is the only thing that may have changed while the evals ran (minutes): look again right before recording.
  const now = await db.getVersion(versionId);
  if (now.status !== 'draft' || now.content_hash !== hash) {
    throw new Error(`corpus version ${versionId} changed while the evals ran (it is ${now.status}, content hash changed: ${now.content_hash !== hash}); nothing was recorded or activated`);
  }

  const mode = evals.mode === 'all' ? 'full' : 'partial';
  try {
    await db.recordEvalPass(versionId, hash, trimReport(evaluated), await evalFingerprint(hash), mode, caseIds(evaluated));
  } catch (error) {
    throw new Error(`could not record the eval pass, nothing was activated: ${error instanceof Error ? error.message : String(error)}. If the server recorded the pass but the reply was lost, the version may be 'ready': run \`pnpm corpus activate ${versionId} --target ${target}\`.`, { cause: error });
  }
  return { pass: true, report: evaluated };
}

type Activation = { db: CorpusDb; target: TargetKind; hook: () => Promise<void>; log: (message: string) => void };

/** Activates a version whose result is recorded; a failure names the retry, so the same evals are not paid for twice. */
export async function activateReady(versionId: string, { db, target, hook, log }: Activation, recorded: 'passed' | 'skipped'): Promise<void> {
  try {
    await activateVersion(versionId, db, hook, log);
  } catch (error) {
    if (error instanceof DeployHookError) throw error; // already says the version is active and how to retry the hook
    const ready = recorded === 'passed' ? `the eval passed and version ${versionId} is ready` : `version ${versionId} is ready (recorded as skipped)`;
    const paid = recorded === 'passed' ? ' Do not publish again: the pass is recorded, and new evals would be paid for.' : '';
    throw new Error(`${ready}, but activation failed: ${error instanceof Error ? error.message : String(error)}. Run \`pnpm corpus activate ${versionId} --target ${target}\` to retry.${paid}`, { cause: error });
  }
}

type ReleaseDeps<R extends GateReport> = EvaluateDeps<R> & {
  evals?: Exclude<EvalSelection, { mode: 'none' }>;
  /** Rebuilds the site after activation (D21). */
  hook: () => Promise<void>;
};

/** `pnpm corpus release` with evals: evaluate and record, then activate and fire the deploy hook (D17). */
export async function releaseDraft<R extends GateReport>(versionId: string, deps: ReleaseDeps<R>): Promise<R> {
  const { db, hook, log = console.log } = deps;
  const { pass, report } = await evaluateDraft(versionId, deps);
  const evaluated = report as R; // a run happened: a skip is not a release with evals
  if (!pass) return evaluated;
  await activateReady(versionId, { db, target: deps.target, hook, log }, 'passed');
  return evaluated;
}

export type ReleaseArgs = { command: 'release'; draftId: string; model: string; maxCostUsd: number | undefined };

/** `rest` are the positionals after `release`; `values` the parsed `--model` / `--max-cost` flags. Throws a plain Error with the problem. */
export function parseReleaseArgs(rest: string[], values: { model?: string | undefined; 'max-cost'?: string | undefined }): ReleaseArgs {
  if (rest.length !== 1) throw new Error('release takes exactly one <draftId>');
  // any id parses; the evals refuse, before any call, one that model.yaml does not price
  const model = values.model ?? CHAT_CONFIG.model;
  if (!/^\S+$/.test(model)) throw new Error('--model needs a model id, without spaces');
  let maxCostUsd: number | undefined;
  const rawCost = values['max-cost'];
  if (rawCost !== undefined) {
    maxCostUsd = Number(rawCost);
    if (rawCost.trim() === '' || !Number.isFinite(maxCostUsd) || maxCostUsd <= 0) throw new Error('--max-cost must be a positive number of dollars');
  }
  return { command: 'release', draftId: rest[0] as string, model, maxCostUsd };
}

/** What the evals package provides to `pnpm corpus release` (the real wiring: Anthropic client, cases, `runEvals`). */
type ReleaseCommandOptions = {
  args: ReleaseArgs & { evals?: Exclude<EvalChoice, { mode: 'none' }> };
  target: TargetKind;
  db: CorpusDb;
  hook: () => Promise<void>;
  env: NodeJS.ProcessEnv;
};
export type ReleaseCommand = (options: ReleaseCommandOptions) => Promise<{ pass: boolean }>;
