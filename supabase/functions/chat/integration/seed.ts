// TEST ONLY: never run against a real project.
//
// Seeds the LOCAL Supabase stack with the fictional fixture corpus (evals/fixtures/corpus, "Alex Example") and makes it the
// active version, for the chat integration suite and `pnpm record:sse`.
//
// Why a script and not a SQL seed file: the corpus rows must carry the content hash the database computes, and the gate
// (D17) must not be bypassed. So this goes through the same paths as production: `pnpm corpus import` (the real import
// tooling) -> the real `record_eval_pass` RPC with the DB-computed hash and a FAKE report -> the real `activate_corpus_version`
// RPC. No owner write touches corpus_versions.status. Nothing here is a migration and `config.toml` [db.seed] does not list
// it, so neither `supabase db reset` nor `db push` can ever apply it.
//
// Plain Node and `fetch` only (no workspace imports): it runs both under Vitest and under `node --import tsx`.
import { spawn } from 'node:child_process';

/** Thrown when asked to seed anything that is not the local stack. */
export class NonLocalDatabaseError extends Error {
  constructor() {
    super('seed refused: SUPABASE_URL is not a loopback address. This seed is TEST ONLY and only runs against the local stack.');
    this.name = 'NonLocalDatabaseError';
  }
}

/** Only 127.0.0.1, localhost and [::1] over http. Never echoes the URL. */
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

type RunResult = { code: number | null; stdout: string; stderr: string };

function run(command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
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

/**
 * Imports the fixture corpus as a draft, records a (fake) passing eval for its DB-computed hash and activates it.
 * Returns the active version id. `key` is the local service-role key; it is never logged.
 */
export async function seedFixtureCorpus(o: { apiUrl: string; serviceKey: string; repoRoot: string }): Promise<{ versionId: string }> {
  assertLocalSupabaseUrl(o.apiUrl);

  // Not the `pnpm corpus` script: it loads .env.local, which this suite must never read.
  const imported = await run(
    process.execPath,
    ['--import', 'tsx', 'tools/corpus/src/cli.ts', 'import', 'evals/fixtures/corpus', '--note', 'TEST ONLY: fixture corpus for the chat integration suite'],
    { cwd: o.repoRoot, env: { ...process.env, SUPABASE_URL: o.apiUrl, SUPABASE_SERVICE_ROLE_KEY: o.serviceKey } },
  );
  const versionId = /as draft version ([0-9a-f-]{36})/.exec(imported.stdout)?.[1];
  if (imported.code !== 0 || versionId === undefined) {
    throw new Error(`seed: corpus import failed (exit ${imported.code}): ${imported.stderr.slice(-500).replaceAll(o.serviceKey, '<key>')}`);
  }

  const rows = (await rest(o.apiUrl, o.serviceKey, `corpus_versions?id=eq.${versionId}&select=content_hash`)) as Array<{ content_hash: string | null }>;
  const hash = rows[0]?.content_hash;
  if (typeof hash !== 'string' || hash === '') throw new Error('seed: the imported draft has no content hash');

  await rest(o.apiUrl, o.serviceKey, 'rpc/record_eval_pass', {
    method: 'POST',
    body: JSON.stringify({ p_version: versionId, p_hash: hash, p_report: { pass: true, note: 'TEST ONLY: fake report, no model was called' } }),
  });
  await rest(o.apiUrl, o.serviceKey, 'rpc/activate_corpus_version', { method: 'POST', body: JSON.stringify({ p_version: versionId }) });
  return { versionId };
}
