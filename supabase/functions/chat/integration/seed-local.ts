// LOCAL ONLY: `pnpm db:seed-local [--personal]`. Seed-only (no db reset, no wipe): makes the fictional fixture corpus
// (data/example/corpus, "Alex Example"), or with --personal the owner's data/personal/corpus, the ACTIVE version in the LOCAL
// Supabase stack, so the owner can preview the page and run the chat function against a real model without the paid eval
// gate. It goes through the same gate paths as seed.ts (the evals are recorded as skipped).
//
// The API URL and the service key come ONLY from `supabase status` of the running local stack, run with a scrubbed
// environment. Neither process.env nor .env.local is ever read, so this can never target a hosted project. Nothing is printed
// but the version id.
//
// Idempotent: the version note carries the source and a hash of its files. If the active version already has that note, nothing is
// written. Otherwise a new version is imported and activated, and a previously active version is archived by the database.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PERSONAL_HINT } from '../../../../tools/content/src/layout.ts';
import { resolveTool } from '../../../../tools/platform/src/run.ts';
import { runCommand } from './proc.ts';
import { assertLocalSupabaseUrl, seedFixtureCorpus } from './seed.ts';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const USAGE = 'usage: pnpm db:seed-local [--personal]  (no flag: the fixture corpus; --personal: your data/personal/corpus)';
const NOT_RUNNING = 'The local Supabase stack is not running: run `pnpm db:start` first.';
const NOT_JSON = '`supabase status` did not return JSON; update the Supabase CLI or report this.';
// The CLI picks its default format from the environment (agent shells get JSON, terminals a table), so ask for JSON explicitly.
const JSON_OUT = ['--output-format', 'json'];

type SeedSource = 'fixture' | 'personal';

const SOURCES = {
  fixture: { dir: 'data/example/corpus', label: 'the fixture corpus (Alex Example)', notePrefix: 'LOCAL SEED: fixture corpus (Alex Example)' },
  personal: { dir: 'data/personal/corpus', label: 'your corpus (data/personal/corpus)', notePrefix: 'LOCAL SEED: personal corpus' },
} as const;

/** No flag seeds the fixture, `--personal` the owner's corpus; anything else fails with usage. */
export function parseSeedArgs(argv: string[]): SeedSource {
  if (argv.length === 0) return 'fixture';
  if (argv.length === 1 && argv[0] === '--personal') return 'personal';
  throw new Error(`unknown argument(s): ${argv.join(' ')}\n${USAGE}`);
}

function jsonFrom(text: string): Record<string, unknown> {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('expected JSON on stdout');
  return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
}

/** Reads API_URL and SERVICE_ROLE_KEY from `supabase status` JSON output. Errors name the variables, never values. */
export function parseStackEnv(statusStdout: string): { apiUrl: string; serviceKey: string } {
  let env: Record<string, unknown>;
  try {
    env = jsonFrom(statusStdout);
  } catch {
    throw new Error(NOT_JSON);
  }
  const apiUrl = env['API_URL'];
  const serviceKey = env['SERVICE_ROLE_KEY'];
  if (typeof apiUrl !== 'string' || typeof serviceKey !== 'string' || apiUrl === '' || serviceKey === '') {
    throw new Error('`supabase status` did not report API_URL and SERVICE_ROLE_KEY.');
  }
  return { apiUrl, serviceKey };
}

/** The version note that marks a seeded version; it names the source and embeds a hash of its files (names and bytes). */
export function seedNote(source: SeedSource, files: Array<{ name: string; content: string }>): string {
  const hash = createHash('sha256');
  for (const file of [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    hash.update(JSON.stringify([file.name, file.content]));
  }
  return `${SOURCES[source].notePrefix} sha256:${hash.digest('hex').slice(0, 16)}`;
}

/** Id of the active version when it was seeded from exactly this content, else null. */
export function alreadySeededId(activeRows: Array<{ id: string; note: string | null }>, note: string): string | null {
  return activeRows.find((row) => row.note === note)?.id ?? null;
}

/** The .md files of the source's corpus directory; a missing directory fails before anything else happens. */
export function readCorpusFiles(root: string, source: SeedSource): Array<{ name: string; content: string }> {
  const dir = join(root, SOURCES[source].dir);
  if (!existsSync(dir)) throw new Error(`${SOURCES[source].dir} does not exist. ${PERSONAL_HINT}`);
  return readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .map((name) => ({ name, content: readFileSync(join(dir, name), 'utf8') }));
}

async function supabase(args: string[]): Promise<{ code: number | null; stdout: string }> {
  // scrubbedEnv() is runCommand's default: nothing from the shell or .env.local reaches the CLI.
  const { command, prefix } = resolveTool('supabase', REPO_ROOT);
  const result = await runCommand(command, [...prefix, ...args, '--workdir', REPO_ROOT], { cwd: REPO_ROOT, timeoutMs: 30_000 });
  return { code: result.code, stdout: result.stdout };
}

/** The API URL and service key of the running local stack; throws NOT_RUNNING / NOT_JSON (no values) otherwise. */
export async function readLocalStack(): Promise<{ apiUrl: string; serviceKey: string }> {
  // exit 1 when the stack's containers are not there
  const status = await supabase(['status', ...JSON_OUT]);
  if (status.code !== 0) throw new Error(NOT_RUNNING);
  const stack = parseStackEnv(status.stdout);
  assertLocalSupabaseUrl(stack.apiUrl);
  return stack;
}

async function main(): Promise<void> {
  const source = parseSeedArgs(process.argv.slice(2));
  const { dir, label } = SOURCES[source];
  const note = seedNote(source, readCorpusFiles(REPO_ROOT, source));
  const { apiUrl, serviceKey } = await readLocalStack();

  const response = await fetch(`${apiUrl}/rest/v1/corpus_versions?status=eq.active&select=id,note`, {
    headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`could not read corpus_versions (HTTP ${response.status}): is the local database migrated? Try \`pnpm db:reset\`.`);
  const existing = alreadySeededId((await response.json()) as Array<{ id: string; note: string | null }>, note);
  if (existing !== null) {
    console.info(`Nothing to do: ${label} is already the active version (${existing}).`);
  } else {
    const { versionId } = await seedFixtureCorpus({ apiUrl, serviceKey, repoRoot: REPO_ROOT, corpusDir: dir, note });
    console.info(`Seeded ${label} and activated version ${versionId} (evals recorded as skipped). A previously active version, if any, is now archived.`);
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
