// LOCAL ONLY: `pnpm db:seed-local`. Seed-only (no db reset, no wipe): makes the fictional fixture corpus (evals/fixtures/corpus,
// "Alex Example") the ACTIVE version in the LOCAL Supabase stack, so the owner can run the chat function against a real model
// without the paid eval gate. It goes through the same gate paths as seed.ts (fake eval report, TEST ONLY).
//
// The API URL and the service key come ONLY from `supabase status --env` of the running local stack, run with a scrubbed
// environment. Neither process.env nor .env.local is ever read, so this can never target a hosted project. Nothing is printed
// but the version id.
//
// Idempotent: the version note carries a hash of the fixture files. If the active version already has that note, nothing is
// written. Otherwise a new version is imported and activated, and a previously active version is archived by the database.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCommand } from './proc.ts';
import { assertLocalSupabaseUrl, seedFixtureCorpus } from './seed.ts';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const FIXTURE_DIR = join(REPO_ROOT, 'evals/fixtures/corpus');
const SUPABASE_BIN = join(REPO_ROOT, 'node_modules/.bin/supabase');
const NOT_RUNNING = 'The local Supabase stack is not running: run `pnpm db:start` first.';

function jsonFrom(text: string): Record<string, unknown> {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('expected JSON on stdout');
  return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
}

/** True when `supabase status` (JSON) reports a reachable, running stack. */
export function isStackRunning(statusStdout: string): boolean {
  try {
    const status = jsonFrom(statusStdout);
    return status['owner'] === 'reachable' && status['lifecycle'] === 'running';
  } catch {
    return false;
  }
}

/** Reads API_URL and SERVICE_ROLE_KEY from `supabase status --env` output. Errors name the variables, never values. */
export function parseStackEnv(statusEnvStdout: string): { apiUrl: string; serviceKey: string } {
  let env: Record<string, unknown>;
  try {
    env = jsonFrom(statusEnvStdout);
  } catch {
    throw new Error(NOT_RUNNING);
  }
  const apiUrl = env['API_URL'];
  const serviceKey = env['SERVICE_ROLE_KEY'];
  if (typeof apiUrl !== 'string' || typeof serviceKey !== 'string' || apiUrl === '' || serviceKey === '') {
    throw new Error('`supabase status --env` did not report API_URL and SERVICE_ROLE_KEY.');
  }
  return { apiUrl, serviceKey };
}

/** The version note that marks a seeded fixture version; it embeds a hash of the fixture files (names and bytes). */
export function fixtureNote(files: Array<{ name: string; content: string }>): string {
  const hash = createHash('sha256');
  for (const file of [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    hash.update(JSON.stringify([file.name, file.content]));
  }
  return `LOCAL SEED: fixture corpus (Alex Example) sha256:${hash.digest('hex').slice(0, 16)}`;
}

/** Id of the active version when it was seeded from exactly this fixture content, else null. */
export function alreadySeededId(activeRows: Array<{ id: string; note: string | null }>, note: string): string | null {
  return activeRows.find((row) => row.note === note)?.id ?? null;
}

function readFixtureFiles(): Array<{ name: string; content: string }> {
  return readdirSync(FIXTURE_DIR)
    .filter((name) => name.endsWith('.md'))
    .map((name) => ({ name, content: readFileSync(join(FIXTURE_DIR, name), 'utf8') }));
}

async function supabase(args: string[]): Promise<{ code: number | null; stdout: string }> {
  // scrubbedEnv() is runCommand's default: nothing from the shell or .env.local reaches the CLI.
  const result = await runCommand(SUPABASE_BIN, [...args, '--workdir', REPO_ROOT], { cwd: REPO_ROOT, timeoutMs: 30_000 });
  return { code: result.code, stdout: result.stdout };
}

async function main(): Promise<void> {
  const status = await supabase(['status']);
  if (status.code !== 0 || !isStackRunning(status.stdout)) throw new Error(NOT_RUNNING);
  const statusEnv = await supabase(['status', '--env']);
  if (statusEnv.code !== 0) throw new Error(NOT_RUNNING);
  const { apiUrl, serviceKey } = parseStackEnv(statusEnv.stdout);
  assertLocalSupabaseUrl(apiUrl);

  const note = fixtureNote(readFixtureFiles());
  const response = await fetch(`${apiUrl}/rest/v1/corpus_versions?status=eq.active&select=id,note`, {
    headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`could not read corpus_versions (HTTP ${response.status}): is the local database migrated? Try \`pnpm db:reset\`.`);
  const existing = alreadySeededId((await response.json()) as Array<{ id: string; note: string | null }>, note);
  if (existing !== null) {
    console.info(`The fixture corpus is already the active version (${existing}); nothing to do.`);
  } else {
    const { versionId } = await seedFixtureCorpus({ apiUrl, serviceKey, repoRoot: REPO_ROOT, note });
    console.info(`Seeded the fixture corpus (Alex Example) and activated version ${versionId}. A previously active version, if any, is now archived.`);
  }
  console.info('Next: serve the function with a real key (README, "Local real-AI run" step 2-3), then start the web app against this stack.');
}

// Run only as a script, not when a test imports the pure parts above.
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
