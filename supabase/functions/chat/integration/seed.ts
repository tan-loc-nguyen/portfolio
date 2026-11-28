// TEST ONLY: never run against a real project.
// Seeds the LOCAL stack with the fictional fixture corpus and activates it (integration suite, `pnpm record:sse`).
// A script, not SQL: it uses the real import and RPCs and records the evals as skipped, so the release gate is not bypassed.
// Not a migration, not in config.toml [db.seed].
import { resolve } from 'node:path';
import { createSupabaseCorpusDb } from '../../../../tools/corpus/src/db.ts';
import { importCorpus } from '../../../../tools/corpus/src/import.ts';

const REQUEST_TIMEOUT_MS = 15_000;

/** Thrown for anything but the local stack. */
export class NonLocalDatabaseError extends Error {
  constructor() {
    super('seed refused: SUPABASE_URL is not a loopback address. This seed is TEST ONLY and only runs against the local stack.');
    this.name = 'NonLocalDatabaseError';
  }
}

/** Only 127.0.0.1, localhost and [::1] over http; never echoes the URL. */
export function assertLocalSupabaseUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new NonLocalDatabaseError();
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  if (!loopback || parsed.protocol !== 'http:' || parsed.username !== '' || parsed.password !== '') throw new NonLocalDatabaseError();
}

/** Imports the corpus in `corpusDir` (relative to `repoRoot`), records the evals as skipped, activates it; returns the version id. */
export async function seedFixtureCorpus(o: {
  apiUrl: string;
  serviceKey: string;
  repoRoot: string;
  corpusDir: string;
  note?: string;
}): Promise<{ versionId: string }> {
  assertLocalSupabaseUrl(o.apiUrl);

  // in process, not through the CLI: only the URL asserted above is used, and nothing loads .env.local
  const db = createSupabaseCorpusDb(o.apiUrl, o.serviceKey, { timeoutMs: REQUEST_TIMEOUT_MS });
  try {
    const { versionId, contentHash } = await importCorpus(resolve(o.repoRoot, o.corpusDir), db, o.note ?? 'TEST ONLY: fixture corpus for the chat integration suite');
    await db.recordEvalSkip(versionId, contentHash);
    await db.activate(versionId);
    return { versionId };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // eslint-disable-next-line preserve-caught-error -- no cause: the original may carry the key
    throw new Error(`seed failed: ${reason.replaceAll(o.serviceKey, '<key>').slice(0, 2000)}`);
  }
}
