import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { LAYOUT, PERSONAL_HINT, checksDir, corpusDir } from '@portfolio/content-tools';
import type { Layout } from '@portfolio/content-tools';
import { activeRowsToDocs as rowsToDocs, readActiveRows } from '@portfolio/corpus-tools/active';
import type { ActiveRow } from '@portfolio/corpus-tools/active';
import { createSupabaseCorpusDb } from '@portfolio/corpus-tools/db';
import { validateCorpus } from '@portfolio/shared';
import type { CorpusDoc } from '@portfolio/shared';
import { parseCorpusDir } from '@portfolio/shared/node';

export const EXAMPLE_CORPUS_DIR = corpusDir(LAYOUT.example);
const PERSONAL_CORPUS_DIR = corpusDir(LAYOUT.personal);

type Corpus = { docs: CorpusDoc[]; contentHashOrFixture: string };
// `example`: the committed fictional corpus; `personal`: the owner's data/personal; `active` and `version`: the database.
export type SourceSpec = { kind: 'example' } | { kind: 'personal' } | { kind: 'active' } | { kind: 'version'; versionId: string };

/**
 * The case directories for a source: the generic cases of content/assistant/checks plus the checks that go with the data
 * (data/example/checks for `example`, data/personal/checks for everything else: the database holds the owner's corpus).
 */
export function caseDirsFor(spec: SourceSpec, { ownOptional = false, layout = LAYOUT }: { ownOptional?: boolean; layout?: Layout } = {}): string[] {
  const data = spec.kind === 'example' ? layout.example : layout.personal;
  const own = checksDir(data);
  // an own directory without a case file counts as none, as in `content:check`
  if (ownOptional && (!existsSync(own) || !readdirSync(own).some((name) => name.endsWith('.yaml')))) return [layout.genericChecks];
  if (!existsSync(own)) throw new Error(`${own} is missing: it holds the eval cases that go with your corpus. ${PERSONAL_HINT}`);
  return [layout.genericChecks, own];
}

function assertValid(docs: CorpusDoc[], where: string): void {
  const checked = validateCorpus(docs);
  if (!checked.ok) throw new Error(`${where} is not a valid corpus: ${checked.errors.map((e) => `${e.slug}: ${e.message}`).join('; ')}`);
}

/**
 * A corpus read from a directory of .md files (`example` or `personal`). The label is `<kind>:<sha256 over the .md files'
 * names and content>`, computed here in Node. It names what was tested in the report and is NOT the database content_hash:
 * it never satisfies the D17 gate.
 */
export async function loadCorpusDir(dir: string, kind: 'example' | 'personal'): Promise<Corpus> {
  if (!existsSync(dir)) throw new Error(`${dir} is missing. ${kind === 'personal' ? PERSONAL_HINT : 'It is committed: restore it from git.'}`);
  const docs = await parseCorpusDir(dir);
  const files = (await readdir(dir, { withFileTypes: true }))
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => e.name)
    .sort();
  const hash = createHash('sha256');
  for (const name of files) hash.update(`${name}\n`).update(await readFile(join(dir, name))).update('\n--\n');
  return { docs, contentHashOrFixture: `${kind}:${hash.digest('hex')}` };
}

export type { ActiveRow };

/** Rows of `public.active_corpus` (0004_reader.sql) to documents; the hash is the one the database computed. */
export function activeRowsToDocs(rows: ActiveRow[]): Corpus {
  const first = rows[0];
  if (first === undefined) throw new Error('no active corpus (the active_corpus view is empty)');
  if (first.content_hash === null || first.content_hash === '') throw new Error('the active corpus version has no content_hash');
  const docs = rowsToDocs(rows);
  assertValid(docs, 'the active corpus');
  return { docs, contentHashOrFixture: first.content_hash };
}

/** The active corpus over PostgREST with the service key (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY). */
async function loadActive(env: NodeJS.ProcessEnv): Promise<Corpus> {
  const url = env['SUPABASE_URL'];
  const key = env['SUPABASE_SERVICE_ROLE_KEY'];
  const missing = [url ? '' : 'SUPABASE_URL', key ? '' : 'SUPABASE_SERVICE_ROLE_KEY'].filter(Boolean);
  if (!url || !key) throw new Error(`missing environment variable(s): ${missing.join(', ')}`);
  return activeRowsToDocs(await readActiveRows(url, key, { signal: AbortSignal.timeout(15_000) }));
}

/** A specific version through the service-role `CorpusDb` adapter: what `corpus:release` evaluates (Task 5.3). */
async function loadVersion(env: NodeJS.ProcessEnv, versionId: string): Promise<Corpus> {
  const url = env['SUPABASE_URL'];
  const key = env['SUPABASE_SERVICE_ROLE_KEY'];
  const missing = [url ? '' : 'SUPABASE_URL', key ? '' : 'SUPABASE_SERVICE_ROLE_KEY'].filter(Boolean);
  if (!url || !key) throw new Error(`missing environment variable(s): ${missing.join(', ')}`);
  const db = createSupabaseCorpusDb(url, key);
  const version = await db.getVersion(versionId);
  if (version.content_hash === null || version.content_hash === '') throw new Error(`corpus version ${versionId} has no content_hash`);
  const docs = await db.getDocs(versionId);
  if (docs.length === 0) throw new Error(`corpus version ${versionId} has no documents`);
  assertValid(docs, `corpus version ${versionId}`);
  return { docs, contentHashOrFixture: version.content_hash };
}

export function loadSource(spec: SourceSpec, env: NodeJS.ProcessEnv): Promise<Corpus> {
  switch (spec.kind) {
    case 'example':
      return loadCorpusDir(EXAMPLE_CORPUS_DIR, 'example');
    case 'personal':
      return loadCorpusDir(PERSONAL_CORPUS_DIR, 'personal');
    case 'active':
      return loadActive(env);
    case 'version':
      return loadVersion(env, spec.versionId);
  }
}
