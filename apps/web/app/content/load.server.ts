// Build-time only (D21, D28). The `.server.ts` suffix makes React Router drop this module, and with it supabase-js
// and `@portfolio/shared/node`, from the client bundle; e2e/build-output.spec.ts proves it on the real output.
import { checkFrontmatter, validateCorpus } from '@portfolio/shared';
import type { CorpusDoc } from '@portfolio/shared';
import { parseCorpusDir } from '@portfolio/shared/node';
import { corpusDir, layout } from '@portfolio/content-tools/layout';
import { activeRowsToDocs, readActiveRows } from '@portfolio/corpus-tools/active';
import type { ActiveRow } from '@portfolio/corpus-tools/active';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { sortExperience, sortProjects } from './format';
import type { ExperienceFm, ProfileFm, ProjectFm, SiteContent, SkillsFm } from './types';

export type { SiteContent };

export type { ActiveRow };

export type LoadDeps = {
  /** Reads the active rows; the default is a service-key read of SUPABASE_URL. Injectable so tests need no network. */
  read?: (signal: AbortSignal) => PromiseLike<readonly ActiveRow[]>;
  /** The fetch of the default reader, so tests can see its request. */
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  /** Build-time notices (stderr). Never receives a URL or a key. */
  warn?: (message: string) => void;
  timeoutMs?: number;
  /** data/example/corpus and data/personal/corpus; the defaults are found from the repo root. */
  exampleDir?: string;
  personalDir?: string;
};

const DEFAULT_TIMEOUT_MS = 15_000;

export type LoadOptions = LoadDeps & {
  /** Test builds only (vite mode, routes/home.tsx): the example corpus, whatever data/personal holds. */
  example?: boolean;
};

/** An env flag that is set to something other than '', '0' or 'false'. */
function isOn(value: string | undefined): boolean {
  return value !== undefined && value !== '' && !/^(0|false)$/i.test(value);
}

/** A build on Vercel, or `vercel build` in Deploy: it publishes. A plain CI build is not one. */
const isDeployBuild = (env: NodeJS.ProcessEnv): boolean => isOn(env['VERCEL']);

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
  if (profile === null) throw new SafeError(`${where} has no profile document`); // unreachable after validateCorpus; keeps the types honest
  return { profile, experience: sortExperience(experience), skills, projects: sortProjects(projects), versionId };
}

/** A deploy build ships the active corpus version or nothing. */
async function loadFromActive(deps: LoadDeps, env: NodeJS.ProcessEnv): Promise<SiteContent> {
  let read = deps.read;
  if (read === undefined) {
    const url = env['SUPABASE_URL'];
    const key = env['SUPABASE_SERVICE_ROLE_KEY'];
    if (!url || !key) {
      const missing = [url ? '' : 'SUPABASE_URL', key ? '' : 'SUPABASE_SERVICE_ROLE_KEY'].filter(Boolean).join(' and ');
      throw new SafeError(`deploy build: ${missing} not set`);
    }
    read = (signal) => readActiveRows(url, key, { signal, ...(deps.fetch && { fetch: deps.fetch }) });
  }

  const controller = new AbortController();
  try {
    let rows: readonly ActiveRow[];
    try {
      rows = await withTimeout(read(controller.signal), deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    } catch (error) {
      throw new SafeError(`could not read the active corpus (${describeError(error)})`);
    }
    if (rows.length === 0) throw new SafeError('deploy build: no active corpus version (publish one with `npm run corpus -- publish --target prod --evals all|none|pick`)');
    return docsToContent(activeRowsToDocs(rows), rows[0]?.version_id ?? null, 'the active corpus');
  } finally {
    controller.abort();
  }
}

async function loadDir(dir: string, where: string): Promise<SiteContent> {
  return docsToContent(await parseCorpusDir(dir), null, where);
}

const noticed = new Set<string>();

/** Once per process: the dev server loads the content on every request. */
function warnOnce(message: string): void {
  if (noticed.has(message)) return;
  noticed.add(message);
  console.warn(`[site content] ${message}`);
}

/**
 * The content of the page, chosen by where the build runs: a deploy build reads the active corpus from the database;
 * every other build reads data/personal/corpus, else the committed fictional data/example/corpus.
 */
export async function loadSiteContent(options: LoadOptions = {}): Promise<SiteContent> {
  const env = options.env ?? process.env;
  const deploy = isDeployBuild(env);
  if (deploy) {
    if (options.example) throw new Error('the example corpus is refused on a deploy build (it would publish the example person)');
    return loadFromActive(options, env);
  }
  const exampleDir = () => options.exampleDir ?? corpusDir(layout(repoRoot()).example);
  if (options.example) return loadDir(exampleDir(), 'the example corpus');

  const warn = options.warn ?? warnOnce;
  const personal = options.personalDir ?? corpusDir(layout(repoRoot()).personal);
  if (existsSync(personal)) {
    warn('using data/personal/corpus');
    return loadDir(personal, 'data/personal/corpus');
  }
  warn('using the example corpus (data/personal/corpus not found)');
  return loadDir(exampleDir(), 'the example corpus');
}

const once = new Map<boolean, Promise<SiteContent>>();

/**
 * `loadSiteContent`, but at most once in this process: React Router prerenders `/` and its `.data` file separately,
 * and both must come from one query (one corpus version).
 */
export function loadSiteContentOnce(options: LoadOptions = {}): Promise<SiteContent> {
  const key = options.example === true;
  let pending = once.get(key);
  if (pending === undefined) {
    pending = loadSiteContent(options);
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
