// What is untested, shown before any deployment.
import type { CiState } from '@portfolio/platform-tools/github';
import { evalFingerprint } from '@portfolio/shared/chat';
import type { ActiveVersion, CorpusDb, EvalMode } from './db';
import { recordedMode, type EvalChoice } from './release';

type UntestedInput = {
  /** The version whose last full eval the current prompt is compared with; null when there is nothing to compare. */
  active: Pick<ActiveVersion, 'eval_full_fingerprint' | 'eval_cases'> | null;
  /** The fingerprint today's prompt, config and model give for `active`'s content. */
  currentFingerprint: string;
  /** What was checked for the corpus that goes live; null when nothing is recorded (the database refuses to activate it). */
  mode: EvalMode | null;
  /** What a partial run checked (categories, or case ids); without it, `active`'s case ids are named. */
  categories?: readonly string[];
  ci?: CiState;
  /** Every eval case of this clone, so a partial run can name what it left out. */
  allCases?: readonly EvalCaseRef[];
};

export type EvalCaseRef = { id: string; category: string };

/** More ids than this in one warning cannot be read. */
const NAMED = 6;

function partialReason(checked: readonly string[], allCases: readonly EvalCaseRef[] | undefined): string {
  if (allCases) {
    const ran = new Set(checked);
    const missed = new Map<string, number>();
    for (const { id, category } of allCases) if (!ran.has(id)) missed.set(category, (missed.get(category) ?? 0) + 1);
    const left = [...missed.values()].reduce((sum, count) => sum + count, 0);
    if (left > 0) {
      const list = [...missed].sort((a, b) => b[1] - a[1]).map(([category, count]) => `${category} ${count}`);
      return `only ${allCases.length - left} of ${allCases.length} eval cases were checked. Not checked: ${list.join(', ')}`;
    }
  }
  return checked.length > NAMED ? `only ${checked.length} eval cases were checked, not all of them` : `only ${checked.join(', ')} were checked`;
}

export function untestedReasons({ active, currentFingerprint, mode, categories, ci, allCases }: UntestedInput): string[] {
  const reasons: string[] = [];
  const full = active?.eval_full_fingerprint ?? null;
  if (full !== null && full !== currentFingerprint) reasons.push('the prompt, config or model changed since the last full eval');
  if (mode === 'skipped') reasons.push('evals were skipped for this corpus');
  // picked categories are few and say it best; otherwise only case ids are on record
  if (mode === 'partial') reasons.push(categories ? `only ${categories.join(', ')} were checked` : partialReason(active?.eval_cases ?? [], allCases));
  if (ci !== undefined && ci !== 'success') reasons.push(`CI on main is ${ci}`);
  return reasons;
}

type Output = {
  /** CI on the tip of main; absent when no site rebuild follows. */
  ci?: () => Promise<CiState>;
  /** How GitHub's main, which the rebuild takes, differs from this clone; absent when no site rebuild follows. */
  main?: () => Promise<string[]>;
  log: (message: string) => void;
};

type Subject = Pick<UntestedInput, 'mode' | 'categories'> & {
  compared: Pick<ActiveVersion, 'content_hash' | 'eval_full_fingerprint' | 'eval_cases'> | null;
};

async function warn({ compared, ...subject }: Subject, { ci, main, log }: Output): Promise<string[]> {
  let state: CiState | undefined;
  let ciUnknown = false;
  try {
    state = await ci?.();
  } catch {
    ciUnknown = true;
  }
  const reasons = untestedReasons({
    ...subject,
    active: compared,
    currentFingerprint: compared?.content_hash ? await evalFingerprint(compared.content_hash) : '',
    ...(state !== undefined && { ci: state }),
  });
  if (ciUnknown) reasons.push('CI on main could not be checked');
  reasons.push(...((await main?.().catch(() => ["what GitHub's main would deploy could not be compared with this clone"])) ?? []));
  for (const reason of reasons) log(`warning: ${reason}`);
  return reasons;
}

/** For `release` and `publish`. A full run checks today's prompt itself, so only the other modes are compared with `previous`. */
export function warnBeforeRelease(previous: ActiveVersion | null, evals: EvalChoice, output: Output): Promise<string[]> {
  const mode = recordedMode(evals);
  return warn({ compared: mode === 'full' ? null : previous, mode, ...(evals.mode === 'pick' && { categories: evals.categories }) }, output);
}

/** For `activate`, also the rollback: what was recorded for that version, against its own last full eval, else the active one's. */
export async function warnBeforeActivate(db: CorpusDb, versionId: string, output: Output): Promise<string[]> {
  const version = await db.getVersion(versionId);
  const compared = version.eval_full_fingerprint !== null ? version : await db.getActive();
  return warn({ compared, mode: version.eval_mode, categories: version.eval_cases ?? [] }, output);
}

/** For `recheck`: it records no version and rebuilds no site, so only how GitHub's main differs from this clone is shown. */
export function warnBeforeRecheck(output: Pick<Output, 'main' | 'log'>): Promise<string[]> {
  return warn({ compared: null, mode: null }, output);
}
