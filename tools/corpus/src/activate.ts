import type { CorpusDb } from './db';
import { DeployHookError } from './deployHook';

/**
 * Makes `versionId` the active corpus version, then runs `hook` (the Vercel deploy hook, D21) so the page is
 * rebuilt from it. This is also the rollback path: any earlier version that still has a passing eval qualifies.
 *
 * The gate is the database (`activate_corpus_version`, D17): it refuses without a passing eval for the current
 * content hash. This function adds no bypass and does not pre-check anything the database decides.
 *
 * Safe to re-run. If the version is already active (a retry after a failed hook or a timed-out request) the RPC
 * is skipped (it would raise "already active") and the hook is fired again.
 *
 * Hook failure after a successful activation throws DeployHookError and leaves the version active: activation is
 * committed, so only the rebuild is missing.
 */
export async function activateVersion(
  versionId: string,
  db: CorpusDb,
  hook: () => Promise<void>,
  log: (message: string) => void = console.log,
): Promise<void> {
  const { status } = await db.getVersion(versionId);
  if (status === 'active') {
    log(`corpus version ${versionId} is already active: skipping activation and re-running the deploy hook`);
  } else {
    await db.activate(versionId);
    log(`corpus version ${versionId} is now active`);
  }

  try {
    await hook();
  } catch (error) {
    // Only our own DeployHookError carries a message that is known to be free of secrets.
    const reason = error instanceof DeployHookError ? error.message : 'unexpected error';
    throw new DeployHookError(
      `corpus version ${versionId} is active, but the deploy hook failed (${reason}), so the site has not been rebuilt. ` +
        `Re-run \`pnpm corpus activate ${versionId}\` to retry the hook; it is safe to re-run.`,
      { cause: error },
    );
  }
}
