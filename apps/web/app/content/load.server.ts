// Build-time only (D21, D28). The `.server.ts` suffix makes React Router drop this module, and with it `postgres`
// and `@portfolio/shared/node`, from the client bundle; e2e/build-output.spec.ts proves it on the real output.
import { checkFrontmatter, validateCorpus } from '@portfolio/shared';
import type { CorpusDoc, DocType, Frontmatter } from '@portfolio/shared';
import { parseCorpusDir } from '@portfolio/shared/node';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import postgres from 'postgres';
import { FALLBACK_CONTENT } from './fallback';
import { sortExperience, sortProjects } from './format';
import type { ExperienceFm, ProfileFm, ProjectFm, SiteContent, SkillsFm } from './types';

export { FALLBACK_CONTENT };
export type { SiteContent };

/** Rows of `public.active_corpus` (supabase/migrations/0004_reader.sql). */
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

/** The part of a `postgres` client this module uses, so tests can inject a fake. */
export type SqlClient = {
  (strings: TemplateStringsArray, ...values: never[]): PromiseLike<readonly ActiveRow[]>;
  end(options?: { timeout?: number }): Promise<void>;
};

export type LoadDeps = {
  sql?: SqlClient;
  /** Creates the database client from the URL; the default is `postgres`. Injectable so tests can see its options. */
  connect?: (url: string, options: Record<string, unknown>) => SqlClient;
  env?: NodeJS.ProcessEnv;
  /** Build-time warnings (stderr). Never receives a URL or credentials. */
  warn?: (message: string) => void;
  timeoutMs?: number;
  fixtureDir?: string;
};

const DEFAULT_TIMEOUT_MS = 15_000;

/** An env flag that is set to something other than '', '0' or 'false' (so `CI=false` is not strict). */
function isOn(value: string | undefined): boolean {
  return value !== undefined && value !== '' && !/^(0|false)$/i.test(value);
}

class SafeError extends Error {
  override readonly name = 'SafeError';
}

/** Walks up from the cwd (apps/web when run by pnpm) to the workspace root, so the path does not depend on the cwd. */
function repoRoot(): string {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    if (dirname(dir) === dir) return resolve(import.meta.dirname, '../../../..');
  }
}

/** A short description of an error that is safe to print: the code or class, never the message (it may hold the host). */
function describeError(error: unknown): string {
  if (error instanceof SafeError) return error.message;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code !== '') return code;
  return error instanceof Error ? error.name : 'unknown error';
}

function withTimeout<T>(work: PromiseLike<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SafeError(`query timed out after ${ms} ms`)), ms);
  });
  return Promise.race([Promise.resolve(work), timeout]).finally(() => clearTimeout(timer));
}

function asDocs(rows: readonly ActiveRow[]): CorpusDoc[] {
  return rows.map((r) => ({
    slug: r.slug,
    type: r.type as DocType,
    title: r.title,
    url: r.url,
    frontmatter: r.frontmatter as Frontmatter,
    body: r.body,
  }));
}

/** Validates the whole corpus with the shared rules, then takes the parsed frontmatter of each page-facing doc. */
function docsToContent(docs: CorpusDoc[], versionId: string | null, where: string): SiteContent {
  const checked = validateCorpus(docs);
  if (!checked.ok) {
    throw new SafeError(`${where} is not a valid corpus: ${checked.errors.map((e) => `${e.slug}: ${e.message}`).join('; ')}`);
  }
  let profile: ProfileFm | null = null;
  let skills: SkillsFm | null = null;
  const experience: ExperienceFm[] = [];
  const projects: ProjectFm[] = [];
  for (const doc of [...docs].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))) {
    if (doc.type === 'how-i-work') continue; // read by the bot only
    const parsed = checkFrontmatter(doc.type, doc.frontmatter);
    if (!parsed.ok) continue; // unreachable after validateCorpus; keeps the types honest
    const fm = parsed.frontmatter;
    if (fm.type === 'profile') profile = fm;
    else if (fm.type === 'skills') skills ??= fm;
    else if (fm.type === 'experience') experience.push(fm);
    else if (fm.type === 'project') projects.push(fm);
  }
  return { profile, experience: sortExperience(experience), skills, projects: sortProjects(projects), versionId };
}

async function loadFromActive(deps: LoadDeps, env: NodeJS.ProcessEnv, warn: (m: string) => void, requireActive: boolean): Promise<SiteContent> {
  // `requireActive` = CORPUS_SOURCE=active-required: the build must have a real active corpus (set on Vercel production once
  // the first corpus is released), so a missing URL or version fails the build instead of shipping the fallback page.
  const strict = requireActive || isOn(env['CI']) || isOn(env['VERCEL']);
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let sql = deps.sql;
  if (sql === undefined) {
    const url = env['CORPUS_READER_DATABASE_URL'];
    if (url === undefined || url === '') {
      if (requireActive) throw new SafeError('CORPUS_SOURCE=active-required but CORPUS_READER_DATABASE_URL is not set');
      warn('CORPUS_READER_DATABASE_URL is not set: building the fallback page (hero and contact only).');
      return FALLBACK_CONTENT;
    }
    const options = {
      max: 1,
      // Supabase's pooler in transaction mode (port 6543, what an IPv4-only builder such as Vercel needs) does not
      // support prepared statements; the build runs one query, so preparing it buys nothing.
      prepare: false,
      connect_timeout: Math.ceil(timeoutMs / 1000),
      idle_timeout: 5,
      connection: { statement_timeout: timeoutMs },
      onnotice: () => undefined,
    };
    sql = deps.connect ? deps.connect(url, options) : (postgres(url, options) as unknown as SqlClient);
  }

  try {
    let rows: readonly ActiveRow[];
    try {
      rows = await withTimeout(
        sql`select version_id, content_hash, slug, type, title, url, frontmatter, body from public.active_corpus order by slug`,
        timeoutMs,
      );
    } catch (error) {
      throw new SafeError(`could not read the active corpus (${describeError(error)})`);
    }
    if (rows.length === 0) {
      if (requireActive) throw new SafeError('CORPUS_SOURCE=active-required but there is no active corpus version');
      warn('There is no active corpus version: building the fallback page (hero and contact only).');
      return FALLBACK_CONTENT;
    }
    return docsToContent(asDocs(rows), rows[0]?.version_id ?? null, 'the active corpus');
  } catch (error) {
    // A configured database that fails must not ship a blank site from CI or Vercel; locally it is a loud fallback.
    if (strict) throw error;
    warn(`${describeError(error)}: building the fallback page.`);
    return FALLBACK_CONTENT;
  } finally {
    await sql.end({ timeout: 5 }).catch(() => undefined);
  }
}

/** CORPUS_REQUIRE_ACTIVE=1 became CORPUS_SOURCE=active-required: a leftover old setting must not silently turn the guard off. */
function rejectRemovedNames(env: NodeJS.ProcessEnv): void {
  const old = env['CORPUS_REQUIRE_ACTIVE'];
  if (old !== undefined && old !== '') {
    throw new Error('CORPUS_REQUIRE_ACTIVE was removed: set CORPUS_SOURCE=active-required instead and delete CORPUS_REQUIRE_ACTIVE');
  }
}

/**
 * The content of the page, chosen by CORPUS_SOURCE (empty or unset = `active`):
 *  - `fixtures`: the fictional corpus (CI, e2e, local work);
 *  - `active`: the active corpus version; without a database URL or a version it builds the fallback page with a warning;
 *  - `active-required`: like `active`, but the build FAILS in those two cases (production, once the first corpus is released).
 */
export async function loadSiteContent(
  explicitSource?: string,
  deps: LoadDeps = {},
): Promise<SiteContent> {
  const env = deps.env ?? process.env;
  rejectRemovedNames(env);
  const source = explicitSource || env['CORPUS_SOURCE'] || 'active'; // '' means unset
  const warn = deps.warn ?? ((message: string) => console.warn(`[site content] ${message}`));
  if (source === 'fixtures') {
    const dir = deps.fixtureDir ?? join(repoRoot(), 'evals/fixtures/corpus');
    return docsToContent(await parseCorpusDir(dir), null, 'the fixture corpus');
  }
  if (source !== 'active' && source !== 'active-required') {
    throw new Error(`unknown CORPUS_SOURCE '${source}' (use 'fixtures', 'active' or 'active-required')`);
  }
  return loadFromActive(deps, env, warn, source === 'active-required');
}

const once = new Map<string, Promise<SiteContent>>();

/**
 * `loadSiteContent`, but at most once per source in this process: React Router prerenders `/` and its `.data` file
 * separately, and both must come from one query (one corpus version, one connection).
 */
export function loadSiteContentOnce(explicitSource?: string, deps: LoadDeps = {}): Promise<SiteContent> {
  const key = explicitSource || (deps.env ?? process.env)['CORPUS_SOURCE'] || 'active';
  let pending = once.get(key);
  if (pending === undefined) {
    pending = loadSiteContent(key, deps);
    once.set(key, pending);
  }
  return pending;
}

export function clearSiteContentCache(): void {
  once.clear();
}

/** Public origin for og:url; null when unknown (no domain is invented). */
export function resolveSiteUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const production = env['VERCEL_PROJECT_PRODUCTION_URL'];
  const deployment = env['VERCEL_URL'];
  const raw = env['SITE_URL'] || (production ? `https://${production}` : deployment ? `https://${deployment}` : '');
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin + (url.pathname === '/' ? '' : url.pathname.replace(/\/$/, ''));
  } catch {
    return null;
  }
}
