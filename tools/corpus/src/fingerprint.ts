import type { CorpusDoc } from '@portfolio/shared';
import { CHAT_CONFIG, evalFingerprint } from '@portfolio/shared/chat';
import type { ChatConfig } from '@portfolio/shared/chat';
import type { CorpusDb } from './db';
import { refuseUnlessTrusted, trimReport } from './release';
import type { GateReport } from './release';

export type FingerprintCheck = { ok: true } | { ok: false; reason: string };

/**
 * D19: the free deploy check. The active version must have a passing eval recorded for the fingerprint of today's
 * prompt, tools, config and model plus its own content. No model calls; it only reads the database and the repo.
 */
export async function checkFingerprint(db: CorpusDb, cfg: ChatConfig = CHAT_CONFIG): Promise<FingerprintCheck> {
  const active = await db.getActive();
  if (active === null) return { ok: false, reason: 'there is no active corpus version' };
  if (active.content_hash === null) return { ok: false, reason: `the active corpus version ${active.id} has no documents (empty content hash)` };
  if (active.eval_fingerprint === null) {
    return { ok: false, reason: `the active corpus version ${active.id} has no recorded eval fingerprint: run \`pnpm corpus recheck\` (it re-runs the eval set and records one)` };
  }
  if (active.eval_fingerprint !== (await evalFingerprint(active.content_hash, cfg))) {
    return { ok: false, reason: `the prompt, tools, config or model changed since the last passing eval of version ${active.id}: run \`pnpm corpus recheck\`` };
  }
  return { ok: true };
}

export type RecheckDeps<R extends GateReport> = {
  db: CorpusDb;
  /** Runs the full D19 eval against these documents; `contentHash` is the active version's `content_hash` (the report label). */
  runEvals: (docs: CorpusDoc[], contentHash: string) => Promise<R>;
  /** Called with the report as soon as the evals finish, before any database change. */
  onReport?: (report: R) => void | Promise<void>;
  log?: (message: string) => void;
};

/**
 * `pnpm corpus recheck`: after a prompt, tool, config or model change, re-run the full eval on the ALREADY ACTIVE
 * corpus and, only on a trustworthy full pass, record the new fingerprint for it. Same content, so no activation and
 * no deploy hook. On failure nothing is recorded (the deploy check keeps blocking until the owner fixes it).
 */
export async function recheckActive<R extends GateReport>(deps: RecheckDeps<R>): Promise<R> {
  const { db, runEvals, onReport, log = console.log } = deps;

  const active = await db.getActive();
  if (active === null) throw new Error('there is no active corpus version: release one first (`pnpm corpus release <draftId>`)');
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
    throw new Error(`the active corpus version changed while the evals ran; nothing was recorded (run \`pnpm corpus recheck\` again)`);
  }

  await db.recordActiveEvalPass(active.id, hash, await evalFingerprint(hash), trimReport(evaluated));
  return evaluated;
}

/** What the evals package provides to `pnpm corpus recheck` (the real wiring: Anthropic client, cases, `runEvals`). */
export type RecheckCommand = (options: { maxCostUsd: number | undefined; db: CorpusDb; env: NodeJS.ProcessEnv }) => Promise<{ pass: boolean }>;
