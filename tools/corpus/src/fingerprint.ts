import type { CorpusDoc } from '@portfolio/shared';
import { CHAT_CONFIG, evalFingerprint } from '@portfolio/shared/chat';
import type { ChatConfig } from '@portfolio/shared/chat';
import type { CorpusDb, EvalMode } from './db';
import { caseIds, refuseUnlessTrusted, trimReport } from './release';
import type { GateReport } from './release';
import type { TargetKind } from './target';

type FingerprintCheck = { ok: boolean; reason?: string; mode: EvalMode | null };

/**
 * D19: the free check. The active version must have a FULL passing eval recorded for the fingerprint of today's prompt,
 * tools, config and model plus its own content. No model calls; it only reads the database and the repo.
 */
export async function checkFingerprint(db: CorpusDb, target: TargetKind, cfg: ChatConfig = CHAT_CONFIG): Promise<FingerprintCheck> {
  const recheck = `\`pnpm corpus recheck --target ${target}\``;
  const active = await db.getActive();
  if (active === null) return { ok: false, reason: 'there is no active corpus version', mode: null };
  const mode = active.eval_mode;
  const no = (reason: string): FingerprintCheck => ({ ok: false, reason, mode });
  if (active.content_hash === null) return no(`the active corpus version ${active.id} has no documents (empty content hash)`);
  if (active.eval_full_fingerprint === null) {
    if (mode === 'skipped') return no(`evals were skipped for the active corpus version ${active.id}: run ${recheck}`);
    if (mode === 'partial') return no(`only some cases were checked for the active corpus version ${active.id}: run ${recheck}`);
    return no(`the active corpus version ${active.id} has no recorded full eval: run ${recheck} (it re-runs the eval set and records one)`);
  }
  if (active.eval_full_fingerprint !== (await evalFingerprint(active.content_hash, cfg))) {
    return no(`the prompt, tools, config or model changed since the last full eval of version ${active.id}: run ${recheck}`);
  }
  return { ok: true, mode };
}

type RecheckDeps<R extends GateReport> = {
  db: CorpusDb;
  /** Named in the commands the messages suggest. */
  target: TargetKind;
  /** Runs the full D19 eval against these documents; `contentHash` is the active version's `content_hash` (the report label). */
  runEvals: (docs: CorpusDoc[], contentHash: string) => Promise<R>;
  /** Called with the report as soon as the evals finish, before any database change. */
  onReport?: (report: R) => void | Promise<void>;
  log?: (message: string) => void;
};

/**
 * `pnpm corpus recheck`: after a prompt, tool, config or model change, re-run the full eval on the ALREADY ACTIVE
 * corpus and, only on a trustworthy full pass, record the new fingerprint for it. Same content, so no activation and
 * no deploy hook. On failure nothing is recorded; that blocks no deploy.
 */
export async function recheckActive<R extends GateReport>(deps: RecheckDeps<R>): Promise<R> {
  const { db, target, runEvals, onReport, log = console.log } = deps;

  const active = await db.getActive();
  if (active === null) throw new Error(`there is no active corpus version: release one first (\`pnpm corpus release <draftId> --target ${target}\`)`);
  const hash = active.content_hash;
  if (hash === null) throw new Error(`the active corpus version ${active.id} has no documents (empty content hash)`);

  const docs = await db.getDocs(active.id);
  const evaluated = await runEvals(docs, hash);
  await onReport?.(evaluated);

  const refused = refuseUnlessTrusted(evaluated, hash, 'recheck', log, onReport !== undefined);
  if (refused !== null) return refused;

  // The active version may have been replaced while the evals ran (minutes): look again right before recording.
  const now = await db.getActive();
  if (now === null || now.id !== active.id || now.content_hash !== hash) {
    throw new Error(`the active corpus version changed while the evals ran; nothing was recorded (run \`pnpm corpus recheck --target ${target}\` again)`);
  }

  await db.recordActiveEvalPass(active.id, hash, await evalFingerprint(hash), trimReport(evaluated), 'full', caseIds(evaluated));
  return evaluated;
}

/** What the evals package provides to `pnpm corpus recheck` (the real wiring: Anthropic client, cases, `runEvals`). */
export type RecheckCommand = (options: { maxCostUsd: number | undefined; target: TargetKind; db: CorpusDb; env: NodeJS.ProcessEnv }) => Promise<{ pass: boolean }>;
