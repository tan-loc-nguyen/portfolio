import type { CorpusDb } from './db';
import { DeployHookError } from './deployHook';

/**
 * Makes `versionId` active, then fires the deploy hook (D21); also the rollback path. The gate is the database (D17).
 * Re-runnable: an already-active version skips the RPC. A hook failure throws DeployHookError, version stays active.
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
    // only DeployHookError is known to be free of secrets
    const reason = error instanceof DeployHookError ? error.message : 'unexpected error';
    throw new DeployHookError(
      `corpus version ${versionId} is active, but the deploy hook failed (${reason}), so the site has not been rebuilt. ` +
        `Re-run \`pnpm corpus activate ${versionId} --target prod\` to retry the hook; it is safe to re-run.`,
    );
  }
}
