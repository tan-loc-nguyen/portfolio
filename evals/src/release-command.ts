import Anthropic from '@anthropic-ai/sdk';
import { releaseDraft } from '@portfolio/corpus-tools/release';
import type { ReleaseCommand } from '@portfolio/corpus-tools/release';
import { estimateTokens, worstCaseUsd } from '@portfolio/shared';
import type { ModelId } from '@portfolio/shared';
import { CHAT_MODEL } from '@portfolio/shared/chat';
import { loadCases } from './cases';
import { formatReport, requireEvalKey } from './cli';
import { GATE_REPEATS, REQUEST_MARGIN_TOKENS, runEvals } from './runner';
import { caseDirsFor } from './sources';

const DEFAULT_MAX_COST_USD = 3; // the evals default (`runEvals`); Task 5.4 measures the real cost and pins it
const CHAT_MAX_TOKENS = 4096; // LIMITS.maxTokens: the most output a chat turn may use
const JUDGE_MODEL: ModelId = 'claude-opus-5-5';
const JUDGE_INPUT_TOKENS = CHAT_MAX_TOKENS + 2000; // a whole answer plus the judge prompt, rounded up
const JUDGE_MAX_TOKENS = 2000;
const TOKEN_ESTIMATE_FACTOR = 1.44; // the runner's estimate when count_tokens is not used

export type GateProjection = { turns: number; upperBoundUsd: number; mayExceedMaxCost: boolean };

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

/**
 * The real wiring of `pnpm corpus release <draftId>` (D17, D19). It lives here, not in `tools/corpus`, because this
 * package already depends on `@portfolio/corpus-tools`; `tools/corpus/src/cli.ts` loads this file on demand.
 *
 * Only ANTHROPIC_EVAL_API_KEY is used (never the production key), and it is checked before anything else, so a
 * missing key refuses before any database call. The Anthropic client is built the same way as in `cli.ts`.
 */
export const releaseCommand: ReleaseCommand = async ({ args, db, hook, env }) => {
  const apiKey = requireEvalKey(env);
  const client = new Anthropic({ apiKey, authToken: null, baseURL: 'https://api.anthropic.com' });
  const cases = loadCases(caseDirsFor({ kind: 'active' }));
  const maxCostUsd = args.maxCostUsd ?? DEFAULT_MAX_COST_USD;

  console.log(`release: draft ${args.draftId}, model ${args.model}, ${cases.length} case(s) x ${GATE_REPEATS} run(s), max cost $${maxCostUsd.toFixed(2)}`);
  if (args.model !== CHAT_MODEL) {
    console.warn(`warning: --model ${args.model} is not the production chat model (${CHAT_MODEL}); the release gate will refuse this run, so it cannot activate a version.`);
  }

  const report = await releaseDraft(args.draftId, {
    db,
    hook,
    runEvals: (docs, contentHash) => {
      const corpusTokens = Math.ceil(estimateTokens(docs.map((d) => JSON.stringify(d)).join('\n')) * TOKEN_ESTIMATE_FACTOR);
      const projection = projectGateCost({ model: args.model, corpusTokens, cases: cases.length, maxCostUsd });
      console.log(
        projection === null
          ? `corpus about ${corpusTokens} tokens (estimate); cost projection unavailable for this prompt size`
          : `corpus about ${corpusTokens} tokens (estimate); projection (upper bound): ${projection.turns} chat turns plus judge calls, at most $${projection.upperBoundUsd.toFixed(2)}` +
              (projection.mayExceedMaxCost ? '; that is above the max cost, so the run may abort (raise it with --max-cost <usd>)' : ''),
      );
      return runEvals({
        client,
        docs,
        cases,
        model: args.model,
        repeats: GATE_REPEATS,
        contentHashOrFixture: contentHash,
        casesTotal: cases.length,
        maxCostUsd,
      });
    },
    onReport: (r) => console.log(formatReport(r)),
  });
  if (report.aborted) {
    console.log(`the run hit the cost limit, so nothing was released: raise it, e.g. \`pnpm corpus release ${args.draftId} --max-cost ${Math.ceil(maxCostUsd * 2)}\``);
  }
  console.log(`total cost: $${report.costUsd.toFixed(4)}`);
  console.log(report.pass ? `corpus version ${args.draftId} is released (ready, then active)` : 'not released: the version is unchanged');
  return { pass: report.pass };
};
