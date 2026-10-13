import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createSupabaseCorpusDb } from '@portfolio/corpus-tools/db';
import { validateCorpus } from '@portfolio/shared';
import type { CorpusDoc, DocType, Frontmatter } from '@portfolio/shared';
import { parseCorpusDir } from '@portfolio/shared/node';
import postgres from 'postgres';

export const REPO_ROOT = resolve(import.meta.dirname, '../..');
export const FIXTURE_DIR = join(REPO_ROOT, 'evals/fixtures/corpus');
export const CASES_DIR = join(REPO_ROOT, 'evals/cases');

export type Corpus = { docs: CorpusDoc[]; contentHashOrFixture: string };
export type SourceSpec = { kind: 'fixtures' } | { kind: 'active' } | { kind: 'version'; versionId: string };

function assertValid(docs: CorpusDoc[], where: string): void {
  const checked = validateCorpus(docs);
  if (!checked.ok) throw new Error(`${where} is not a valid corpus: ${checked.errors.map((e) => `${e.slug}: ${e.message}`).join('; ')}`);
}

/**
 * The fictional fixture corpus. The label is `fixtures:<sha256 over the .md files' names and content>`, computed here in
 * Node. It names what was tested in the report and is NOT the database content_hash: it never satisfies the D17 gate.
 */
export async function loadFixtures(dir: string): Promise<Corpus> {
  const docs = await parseCorpusDir(dir);
  const files = (await readdir(dir, { withFileTypes: true }))
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => e.name)
    .sort();
  const hash = createHash('sha256');
  for (const name of files) hash.update(`${name}\n`).update(await readFile(join(dir, name))).update('\n--\n');
  return { docs, contentHashOrFixture: `fixtures:${hash.digest('hex')}` };
}

export type ActiveRow = {
  version_id: string;
  content_hash: string | null;
  slug: string;
  type: string;
  title: string;
  url: string | null;
  frontmatter: unknown;
  body: string;
};

/** Rows of `public.active_corpus` (0004_reader.sql) to documents; the hash is the one the database computed. */
export function activeRowsToDocs(rows: ActiveRow[]): Corpus {
  const first = rows[0];
  if (first === undefined) throw new Error('no active corpus (the active_corpus view is empty)');
  if (first.content_hash === null || first.content_hash === '') throw new Error('the active corpus version has no content_hash');
  const docs = rows.map((r) => ({
    slug: r.slug,
    type: r.type as DocType,
    title: r.title,
    url: r.url,
    frontmatter: r.frontmatter as Frontmatter,
    body: r.body,
  }));
  assertValid(docs, 'the active corpus');
  return { docs, contentHashOrFixture: first.content_hash };
}

/** The active corpus through the read-only `corpus_reader` connection (CORPUS_READER_DATABASE_URL). */
async function loadActive(env: NodeJS.ProcessEnv): Promise<Corpus> {
  const url = env['CORPUS_READER_DATABASE_URL'];
  if (url === undefined || url === '') throw new Error('missing environment variable: CORPUS_READER_DATABASE_URL');
  const sql = postgres(url, { max: 1, connect_timeout: 15, idle_timeout: 5, onnotice: () => undefined });
  try {
    const rows = await sql<ActiveRow[]>`
      select version_id, content_hash, slug, type, title, url, frontmatter, body
      from public.active_corpus
      order by slug`;
    return activeRowsToDocs([...rows]);
  } finally {
    await sql.end({ timeout: 5 });
  }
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
    case 'fixtures':
      return loadFixtures(FIXTURE_DIR);
    case 'active':
      return loadActive(env);
    case 'version':
      return loadVersion(env, spec.versionId);
  }
}
