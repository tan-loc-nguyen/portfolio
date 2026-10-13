import Anthropic from '@anthropic-ai/sdk';
import { releaseDraft } from '@portfolio/corpus-tools/release';
import type { ReleaseCommand } from '@portfolio/corpus-tools/release';
import { loadCases } from './cases';
import { formatReport, requireEvalKey } from './cli';
import { GATE_REPEATS, runEvals } from './runner';
import { CASES_DIR } from './sources';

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
  const cases = loadCases(CASES_DIR);

  console.log(
    `release: draft ${args.draftId}, model ${args.model}, ${cases.length} case(s) x ${GATE_REPEATS} run(s)${args.maxCostUsd !== undefined ? `, max cost $${args.maxCostUsd.toFixed(2)}` : ''}`,
  );
  const report = await releaseDraft(args.draftId, {
    db,
    hook,
    runEvals: (docs, contentHash) =>
      runEvals({
        client,
        docs,
        cases,
        model: args.model,
        repeats: GATE_REPEATS,
        contentHashOrFixture: contentHash,
        casesTotal: cases.length,
        ...(args.maxCostUsd !== undefined && { maxCostUsd: args.maxCostUsd }),
      }),
    onReport: (r) => console.log(formatReport(r)),
  });
  console.log(`total cost: $${report.costUsd.toFixed(4)}`);
  console.log(report.pass ? `corpus version ${args.draftId} is released (ready, then active)` : 'not released: the version is unchanged');
  return { pass: report.pass };
};
