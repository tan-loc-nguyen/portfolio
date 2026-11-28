import { recheckActive } from '@portfolio/corpus-tools/fingerprint';
import type { RecheckCommand } from '@portfolio/corpus-tools/fingerprint';
import { PROVIDER_KEY_NAMES } from '@portfolio/corpus-tools/eval-keys';
import type { ReviewAssistant } from '@portfolio/corpus-tools/review';
import { releaseDraft } from '@portfolio/corpus-tools/release';
import type { EvalChoice, EvalSelection, ReleaseCommand } from '@portfolio/corpus-tools/release';
import { ownerName, worstCaseUsd } from '@portfolio/shared';
import type { CorpusDoc, Prices } from '@portfolio/shared';
import { CHAT_CONFIG, MODEL_CONFIG } from '@portfolio/shared/chat';
import { loadCases } from './cases';
import { formatReport, resolveEvalKey, resolveEvalKeys } from './cli';
import { evalClients, judgeFor } from './clients';
import type { EvalClients } from './clients';
import { worstJudgeUsd } from './judge';
import { draftAddition, groupQuestions, worstReviewUsd } from './review';
import { GATE_REPEATS, REQUEST_MARGIN_TOKENS, casesForCategories, configuredPrices, estimateCorpusTokens, runEvals } from './runner';
import type { EvalReport } from './runner';
import { caseDirsFor } from './sources';

const DEFAULT_MAX_COST_USD = 3; // the evals default (`runEvals`)
const CHAT_MAX_TOKENS = 4096; // LIMITS.maxTokens: the most output a chat turn may use

type GateProjection = { turns: number; upperBoundUsd: number; mayExceedMaxCost: boolean };

/**
 * An UPPER BOUND on what a full gate run can cost: every chat turn at the worst-case price (no cache discount, full
 * max_tokens output) plus one worst-case judge call per turn. Real runs cost much less (prompt caching, short answers);
 * this only tells the owner whether `--max-cost` could abort the run.
 */
export function projectGateCost(o: { prices: Prices; judgePrices?: Prices; corpusTokens: number; cases: number; maxCostUsd: number }): GateProjection {
  const turns = o.cases * GATE_REPEATS;
  const chat = worstCaseUsd(o.prices, o.corpusTokens + REQUEST_MARGIN_TOKENS, CHAT_MAX_TOKENS);
  const judge = worstJudgeUsd(o.judgePrices ?? MODEL_CONFIG.judge.prices);
  const upperBoundUsd = turns * (chat + judge);
  return { turns, upperBoundUsd, mayExceedMaxCost: upperBoundUsd > o.maxCostUsd };
}

/** The full gate run (same cases, repeats and cost projection) that `release` and `recheck` both use. */
function gateRunner(o: { clients: EvalClients; cases: ReturnType<typeof loadCases>; casesTotal?: number; model: string; prices: Prices; maxCostUsd: number }) {
  return (docs: CorpusDoc[], contentHash: string) => {
    const corpusTokens = estimateCorpusTokens(docs);
    const projection = projectGateCost({ prices: o.prices, corpusTokens, cases: o.cases.length, maxCostUsd: o.maxCostUsd });
    // printed before the first paid call
    console.log(
      `${o.cases.length} case(s) x ${GATE_REPEATS} run(s); corpus about ${corpusTokens} tokens (estimate); projection (upper bound): ${projection.turns} chat turns plus judge calls, at most $${projection.upperBoundUsd.toFixed(2)}; the run stops above $${o.maxCostUsd.toFixed(2)}` +
        (projection.mayExceedMaxCost ? '; the upper bound is above that, so the run may abort (raise it with --max-cost <usd>)' : ''),
    );
    return runEvals({
      clients: o.clients,
      docs,
      cases: o.cases,
      model: o.model,
      prices: o.prices,
      repeats: GATE_REPEATS,
      contentHashOrFixture: contentHash,
      casesTotal: o.casesTotal ?? o.cases.length,
      maxCostUsd: o.maxCostUsd,
    });
  };
}

/** Grouping and drafting for the review of saved questions: the judge's model, with the judge provider's key. */
export function reviewAssistant({ env }: { env: NodeJS.ProcessEnv }): ReviewAssistant {
  const { provider, model, prices } = MODEL_CONFIG.judge;
  const found = resolveEvalKey(provider, env);
  if (found === null) {
    const names = PROVIDER_KEY_NAMES[provider];
    throw new Error(`missing environment variable: ${names.eval} (or ${names.chat}), the key for ${provider}`);
  }
  const client = judgeFor(found.key);
  const judge = { model, prices };
  return {
    model,
    groupCostUsd: (docs, questions) => worstReviewUsd(prices, 'group', docs, JSON.stringify(questions)),
    draftCostUsd: (docs) => worstReviewUsd(prices, 'draft', docs, 'x'.repeat(4000)),
    group: (docs, questions) => groupQuestions(client, judge, { name: ownerName(docs), docs, questions }),
    draft: (docs, input) => draftAddition(client, judge, { name: ownerName(docs), docs, ...input }),
  };
}

/** Which cases a run on the live corpus would use, for saying what a partial run left out. */
export const listCases = (dirs: string[] = caseDirsFor({ kind: 'active' }, { ownOptional: true })) => loadCases(dirs).map(({ id, category }) => ({ id, category }));

/** What each choice would cost, for the picker, with no key and no call: `of()` is all, `of(categories)` a pick. */
export function estimateGate({ docs, dirs = caseDirsFor({ kind: 'active' }, { ownOptional: true }) }: { docs: CorpusDoc[]; dirs?: string[] }) {
  const all = loadCases(dirs);
  const corpusTokens = estimateCorpusTokens(docs);
  return {
    maxCostUsd: DEFAULT_MAX_COST_USD,
    of(categories?: readonly string[]) {
      const cases = categories ? all.filter((c) => categories.includes(c.category)).length : all.length;
      const { upperBoundUsd } = projectGateCost({ prices: CHAT_CONFIG.prices, corpusTokens, cases, maxCostUsd: DEFAULT_MAX_COST_USD });
      return { cases, upperBoundUsd };
    },
  };
}

type GateOptions = {
  env: NodeJS.ProcessEnv;
  choice: Exclude<EvalChoice, { mode: 'none' }>;
  model: string;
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
 * The eval gate of `release` and `publish`: the cases of the chosen mode, run the same way. The keys are checked first,
 * so a missing key or a model without a price refuses before anything is read or written.
 */
export async function createGate({ env, choice, model, maxCostUsd = DEFAULT_MAX_COST_USD }: GateOptions): Promise<Gate> {
  const keys = resolveEvalKeys(env);
  const prices = configuredPrices(model);
  const clients = evalClients(keys);
  const all = loadCases(caseDirsFor({ kind: 'active' }, { ownOptional: choice.mode === 'pick' }));
  const cases = choice.mode === 'pick' ? casesForCategories(all, choice.categories) : all;
  return {
    selection: choice.mode === 'pick' ? { ...choice, caseIds: cases.map((c) => c.id) } : choice,
    cases: cases.length,
    maxCostUsd,
    run: gateRunner({ clients, cases, casesTotal: all.length, model, prices, maxCostUsd }),
    format: formatReport,
  };
}

/**
 * The real wiring of `pnpm corpus release <draftId>`. It lives here, not in `tools/corpus`, because this
 * package already depends on `@portfolio/corpus-tools`; `tools/corpus/src/cli.ts` loads this file on demand.
 *
 * The keys (see `resolveEvalKeys`) are checked before anything else, so a missing key refuses before any database call.
 */
export const releaseCommand: ReleaseCommand = async ({ args, target, db, hook, env }) => {
  const gate = await createGate({ env, choice: args.evals ?? { mode: 'all' }, model: args.model, maxCostUsd: args.maxCostUsd });
  const { maxCostUsd } = gate;

  console.log(`release: draft ${args.draftId}, model ${args.model}, ${gate.cases} case(s) x ${GATE_REPEATS} run(s), max cost $${maxCostUsd.toFixed(2)}`);
  if (args.model !== CHAT_CONFIG.model) {
    console.warn(`warning: --model ${args.model} is not the production chat model (${CHAT_CONFIG.model}); the release gate will refuse this run, so it cannot activate a version.`);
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
 * `pnpm corpus recheck`: the same full eval on the ALREADY ACTIVE corpus, after a prompt, tool, config or model
 * change; on a trustworthy pass the new eval fingerprint is recorded, so `fingerprint-check` passes. The keys are
 * checked before any database call.
 */
export const recheckCommand: RecheckCommand = async ({ maxCostUsd: requested, target, db, env }) => {
  const clients = evalClients(resolveEvalKeys(env));
  const cases = loadCases(caseDirsFor({ kind: 'active' }));
  const maxCostUsd = requested ?? DEFAULT_MAX_COST_USD;

  console.log(`recheck: the active corpus version, model ${CHAT_CONFIG.model}, ${cases.length} case(s) x ${GATE_REPEATS} run(s), max cost $${maxCostUsd.toFixed(2)}`);
  const report = await recheckActive({
    db,
    target,
    runEvals: gateRunner({ clients, cases, model: CHAT_CONFIG.model, prices: CHAT_CONFIG.prices, maxCostUsd }),
    onReport: (r) => console.log(formatReport(r)),
  });
  if (report.aborted) console.log(`the run hit the cost limit, so nothing was recorded: raise it, e.g. \`pnpm corpus recheck --target ${target} --max-cost ${Math.ceil(maxCostUsd * 2)}\``);
  console.log(`total cost: $${report.costUsd.toFixed(4)}`);
  console.log(report.pass ? 'the active version now has a passing eval for this prompt, config and model' : 'nothing was recorded: this run gave the active version no passing eval for this prompt, config and model. This does not block deploys.');
  return { pass: report.pass };
};
