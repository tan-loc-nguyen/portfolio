// `pnpm corpus publish` (spec 7.5): import, evaluate in the chosen mode, warn, confirm, activate, rebuild the site.
import type { CorpusDoc } from '@portfolio/shared';
import type { CiState } from '@portfolio/platform-tools/github';
import type { CorpusDb } from './db';
import { assertImportAllowed, importCorpus } from './import';
import { activateReady, evaluateDraft, type EvalSelection, type GateReport } from './release';
import type { TargetKind } from './target';
import { warnBeforeRelease } from './warnings';

export type PublishDeps<R extends GateReport> = {
  db: CorpusDb;
  dir: string;
  note: string;
  target: TargetKind;
  targetUrl: string;
  evals: EvalSelection;
  /** Required unless the evals are skipped. */
  runEvals?: (docs: CorpusDoc[], contentHash: string) => Promise<R>;
  onReport?: (report: R) => void;
  /** CI on the tip of main; absent when no site rebuild follows. */
  ci?: () => Promise<CiState>;
  /** How GitHub's main differs from this clone; absent when no site rebuild follows. */
  main?: () => Promise<string[]>;
  /** Shown the warnings; false stops before activation. */
  confirm: (reasons: string[]) => Promise<boolean>;
  /** Rebuilds the site; null when there is nothing to rebuild (the local target). */
  hook: (() => Promise<void>) | null;
  log: (message: string) => void;
};

export async function publishCorpus<R extends GateReport>(deps: PublishDeps<R>): Promise<{ published: boolean; versionId: string }> {
  const { db, evals, log } = deps;
  const previous = await db.getActive();
  const { versionId } = await importCorpus(deps.dir, db, deps.note, (docs) => assertImportAllowed(deps.dir, docs, deps.targetUrl));
  log(`imported ${deps.dir} as draft version ${versionId}`);

  const evaluated = await evaluateDraft<R>(versionId, {
    db,
    target: deps.target,
    evals,
    runEvals: deps.runEvals ?? (() => Promise.reject(new Error('no eval runner for this publish'))),
    ...(deps.onReport && { onReport: deps.onReport }),
    log,
  });
  if (!evaluated.pass) {
    const skip = 'To publish without a pass, run again with --evals none (recorded as skipped, never as a pass).';
    // a run is only ever aborted by the cost limit
    const next = evaluated.report?.aborted ? `The run hit the cost limit: what it spent is spent. Run again with a higher --max-cost. ${skip}` : skip;
    log(`nothing was published: version ${versionId} stays a draft. ${next}`);
    return { published: false, versionId };
  }

  const reasons = await warnBeforeRelease(previous, evals, { ...(deps.ci && { ci: deps.ci }), ...(deps.main && { main: deps.main }), log });

  if (!(await deps.confirm(reasons))) {
    log(`not published: version ${versionId} is ready; activate it later with \`pnpm corpus activate ${versionId} --target ${deps.target}\``);
    return { published: false, versionId };
  }
  const hook = deps.hook ?? (async () => log('local target: no site rebuild'));
  await activateReady(versionId, { db, target: deps.target, hook, log }, evals.mode === 'none' ? 'skipped' : 'passed');
  return { published: true, versionId };
}
