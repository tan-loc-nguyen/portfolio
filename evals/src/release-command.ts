import Anthropic from '@anthropic-ai/sdk';
import { recheckActive } from '@portfolio/corpus-tools/fingerprint';
import type { RecheckCommand } from '@portfolio/corpus-tools/fingerprint';
import { releaseDraft } from '@portfolio/corpus-tools/release';
import type { EvalChoice, EvalSelection, ReleaseCommand } from '@portfolio/corpus-tools/release';
import { estimateTokens, worstCaseUsd } from '@portfolio/shared';
import type { CorpusDoc } from '@portfolio/shared';
import type { ModelId } from '@portfolio/shared';
import { CHAT_MODEL } from '@portfolio/shared/chat';
import { loadCases } from './cases';
import { formatReport, requireEvalKey } from './cli';
import { GATE_REPEATS, REQUEST_MARGIN_TOKENS, casesForCategories, runEvals } from './runner';
import type { EvalReport } from './runner';
import { caseDirsFor } from './sources';

const DEFAULT_MAX_COST_USD = 3; // the evals default (`runEvals`); Task 5.4 measures the real cost and pins it
const CHAT_MAX_TOKENS = 4096; // LIMITS.maxTokens: the most output a chat turn may use
const JUDGE_MODEL: ModelId = 'claude-opus-5-5';
const JUDGE_INPUT_TOKENS = CHAT_MAX_TOKENS + 2000; // a whole answer plus the judge prompt, rounded up
const JUDGE_MAX_TOKENS = 2000;
const TOKEN_ESTIMATE_FACTOR = 1.44; // the runner's estimate when count_tokens is not used

type GateProjection = { turns: number; upperBoundUsd: number; mayExceedMaxCost: boolean };

/**
 * An UPPER BOUND on what a full gate run can cost: every chat turn at the worst-case price (no cache discount, full
 * max_tokens output) plus one worst-case judge call per turn. Real runs cost much less (prompt caching, short answers);
 * this only tells the owner whether `--max-cost` could abort the run. Null when the price table cannot cover the prompt.
 */
export function projectGateCost(o: { model: ModelId; corpusTokens: number; cases: number; maxCostUsd: number }): GateProjection | null {
  const turns = o.cases * GATE_REPEATS;
  try {
    const chat = worstCaseUsd(o.model, o.corpusTokens + REQUEST_MARGIN_TOKENS, CHAT_MAX_TOKENS);
    const judge = worstCaseUsd(JUDGE_MODEL, JUDGE_INPUT_TOKENS, JUDGE_MAX_TOKENS);
    const upperBoundUsd = turns * (chat + judge);
    return { turns, upperBoundUsd, mayExceedMaxCost: upperBoundUsd > o.maxCostUsd };
  } catch {
    return null;
  }
}

/** The full D19 gate run (same cases, repeats and cost projection) that `release` and `recheck` both use. */
function gateRunner(o: { client: Anthropic; cases: ReturnType<typeof loadCases>; casesTotal?: number; model: ModelId; maxCostUsd: number }) {
  return (docs: CorpusDoc[], contentHash: string) => {
    const corpusTokens = Math.ceil(estimateTokens(docs.map((d) => JSON.stringify(d)).join('\n')) * TOKEN_ESTIMATE_FACTOR);
    const projection = projectGateCost({ model: o.model, corpusTokens, cases: o.cases.length, maxCostUsd: o.maxCostUsd });
    console.log(
      projection === null
        ? `corpus about ${corpusTokens} tokens (estimate); cost projection unavailable for this prompt size`
        : `corpus about ${corpusTokens} tokens (estimate); projection (upper bound): ${projection.turns} chat turns plus judge calls, at most $${projection.upperBoundUsd.toFixed(2)}` +
            (projection.mayExceedMaxCost ? '; that is above the max cost, so the run may abort (raise it with --max-cost <usd>)' : ''),
    );
    return runEvals({
      client: o.client,
      docs,
      cases: o.cases,
      model: o.model,
      repeats: GATE_REPEATS,
      contentHashOrFixture: contentHash,
      casesTotal: o.casesTotal ?? o.cases.length,
      maxCostUsd: o.maxCostUsd,
    });
  };
}

type GateOptions = {
  env: NodeJS.ProcessEnv;
  choice: Exclude<EvalChoice, { mode: 'none' }>;
  model: ModelId;
  maxCostUsd: number | undefined;
};

type Gate = {
  selection: Exclude<EvalSelection, { mode: 'none' }>;
  cases: number;
  maxCostUsd: number;
  run: (docs: CorpusDoc[], contentHash: string) => Promise<EvalReport>;
  format: (report: EvalReport) => string;
};

/**
 * The eval gate of `release` and `publish`: the cases of the chosen mode, run D19 style. The eval key is checked first,
 * so a missing key refuses before anything is read or written.
 */
export async function createGate({ env, choice, model, maxCostUsd = DEFAULT_MAX_COST_USD }: GateOptions): Promise<Gate> {
  const apiKey = requireEvalKey(env);
  const client = new Anthropic({ apiKey, authToken: null, baseURL: 'https://api.anthropic.com' });
  const all = loadCases(caseDirsFor({ kind: 'active' }, { ownOptional: choice.mode === 'pick' }));
  const cases = choice.mode === 'pick' ? casesForCategories(all, choice.categories) : all;
  return {
    selection: choice.mode === 'pick' ? { ...choice, caseIds: cases.map((c) => c.id) } : choice,
    cases: cases.length,
    maxCostUsd,
    run: gateRunner({ client, cases, casesTotal: all.length, model, maxCostUsd }),
    format: formatReport,
  };
}

/**
 * The real wiring of `pnpm corpus release <draftId>` (D17, D19). It lives here, not in `tools/corpus`, because this
 * package already depends on `@portfolio/corpus-tools`; `tools/corpus/src/cli.ts` loads this file on demand.
 *
 * Only ANTHROPIC_EVAL_API_KEY is used (never the production key), and it is checked before anything else, so a
 * missing key refuses before any database call. The Anthropic client is built the same way as in `cli.ts`.
 */
export const releaseCommand: ReleaseCommand = async ({ args, target, db, hook, env }) => {
  const gate = await createGate({ env, choice: args.evals ?? { mode: 'all' }, model: args.model, maxCostUsd: args.maxCostUsd });
  const { maxCostUsd } = gate;

  console.log(`release: draft ${args.draftId}, model ${args.model}, ${gate.cases} case(s) x ${GATE_REPEATS} run(s), max cost $${maxCostUsd.toFixed(2)}`);
  if (args.model !== CHAT_MODEL) {
    console.warn(`warning: --model ${args.model} is not the production chat model (${CHAT_MODEL}); the release gate will refuse this run, so it cannot activate a version.`);
  }

  const report = await releaseDraft(args.draftId, {
    db,
    target,
    hook,
    evals: gate.selection,
    runEvals: gate.run,
    onReport: (r) => console.log(gate.format(r)),
  });
  if (report.aborted) {
    // without these the retry would run every eval
    const pick = args.evals?.mode === 'pick' ? ` --evals pick --categories ${args.evals.categories.join(',')}` : '';
    console.log(`the run hit the cost limit, so nothing was released: raise it, e.g. \`pnpm corpus release ${args.draftId} --target ${target}${pick} --max-cost ${Math.ceil(maxCostUsd * 2)}\``);
  }
  console.log(`total cost: $${report.costUsd.toFixed(4)}`);
  console.log(report.pass ? `corpus version ${args.draftId} is released (ready, then active)` : 'not released: the version is unchanged');
  return { pass: report.pass };
};

/**
 * `pnpm corpus recheck` (D19): the same full eval on the ALREADY ACTIVE corpus, after a prompt, tool, config or model
 * change; on a trustworthy pass the new eval fingerprint is recorded, so `fingerprint-check` passes. Only
 * ANTHROPIC_EVAL_API_KEY is used, and it is checked before any database call.
 */
export const recheckCommand: RecheckCommand = async ({ maxCostUsd: requested, target, db, env }) => {
  const apiKey = requireEvalKey(env);
  const client = new Anthropic({ apiKey, authToken: null, baseURL: 'https://api.anthropic.com' });
  const cases = loadCases(caseDirsFor({ kind: 'active' }));
  const maxCostUsd = requested ?? DEFAULT_MAX_COST_USD;

  console.log(`recheck: the active corpus version, model ${CHAT_MODEL}, ${cases.length} case(s) x ${GATE_REPEATS} run(s), max cost $${maxCostUsd.toFixed(2)}`);
  const report = await recheckActive({
    db,
    target,
    runEvals: gateRunner({ client, cases, model: CHAT_MODEL, maxCostUsd }),
    onReport: (r) => console.log(formatReport(r)),
  });
  if (report.aborted) console.log(`the run hit the cost limit, so nothing was recorded: raise it, e.g. \`pnpm corpus recheck --target ${target} --max-cost ${Math.ceil(maxCostUsd * 2)}\``);
  console.log(`total cost: $${report.costUsd.toFixed(4)}`);
  console.log(report.pass ? 'the active version now has a passing eval for this prompt, config and model' : 'nothing was recorded: this run gave the active version no passing eval for this prompt, config and model. This does not block deploys.');
  return { pass: report.pass };
};
