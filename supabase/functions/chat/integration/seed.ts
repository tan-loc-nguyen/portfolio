// TEST ONLY: never run against a real project.
// Seeds the LOCAL stack with the fictional fixture corpus and activates it (integration suite, `pnpm record:sse`).
// A script, not SQL: it uses the real import and RPCs (fake eval report), so the D17 gate is not bypassed.
// Not a migration, not in config.toml [db.seed].
import { runCommand, scrubbedEnv } from './proc.ts';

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

async function rest(apiUrl: string, key: string, path: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(`${apiUrl}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json', ...init.headers },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`seed: ${init.method ?? 'GET'} ${path.split('?')[0]} failed with HTTP ${response.status}`);
  return text === '' ? null : (JSON.parse(text) as unknown);
}

/** Imports the corpus in `corpusDir` (relative to `repoRoot`), records a fake passing eval, activates it; returns the version id. */
export async function seedFixtureCorpus(o: {
  apiUrl: string;
  serviceKey: string;
  repoRoot: string;
  corpusDir: string;
  note?: string;
  reportNote?: string;
}): Promise<{ versionId: string }> {
  assertLocalSupabaseUrl(o.apiUrl);

  // not `pnpm corpus`: it loads .env.local, which this suite must never read
  const imported = await runCommand(
    process.execPath,
    ['--import', 'tsx', 'tools/corpus/src/cli.ts', 'import', o.corpusDir, '--note', o.note ?? 'TEST ONLY: fixture corpus for the chat integration suite'],
    { cwd: o.repoRoot, env: { ...scrubbedEnv(), SUPABASE_URL: o.apiUrl, SUPABASE_SERVICE_ROLE_KEY: o.serviceKey }, timeoutMs: 120_000 },
  );
  const versionId = /as draft version ([0-9a-f-]{36})/.exec(imported.stdout)?.[1];
  if (imported.code !== 0 || versionId === undefined) {
    throw new Error(`seed: corpus import failed (exit ${imported.code}): ${imported.stderr.replaceAll(o.serviceKey, '<key>').slice(0, 2000)}`);
  }

  const rows = (await rest(o.apiUrl, o.serviceKey, `corpus_versions?id=eq.${versionId}&select=content_hash`)) as Array<{ content_hash: string | null }>;
  const hash = rows[0]?.content_hash;
  if (typeof hash !== 'string' || hash === '') throw new Error('seed: the imported draft has no content hash');

  await rest(o.apiUrl, o.serviceKey, 'rpc/record_eval_pass', {
    method: 'POST',
    body: JSON.stringify({ p_version: versionId, p_hash: hash, p_report: { pass: true, note: o.reportNote ?? 'TEST ONLY: fake report, no model was called' } }),
  });
  await rest(o.apiUrl, o.serviceKey, 'rpc/activate_corpus_version', { method: 'POST', body: JSON.stringify({ p_version: versionId }) });
  return { versionId };
}
