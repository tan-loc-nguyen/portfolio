import { afterEach, describe, expect, it, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearSiteContentCache, loadSiteContent as loadReal, loadSiteContentOnce as loadOnceReal, resolveSiteUrl, type ActiveRow, type LoadDeps } from './load.server';

// Hermetic: the owner's real data/personal (git-ignored, may exist on this machine) must never change a result here.
const NO_PERSONAL = '/nonexistent/data/personal/corpus';
type Options = Parameters<typeof loadReal>[0];
const loadSiteContent = (options: Options = {}) => loadReal({ personalDir: NO_PERSONAL, ...options });
const loadSiteContentOnce = (options: Options = {}) => loadOnceReal({ personalDir: NO_PERSONAL, ...options });

const URL_ = 'https://proj-ref.supabase.co';
const KEY = 'sb_secret_TESTKEY0123456789';

const experienceRow = (over: Partial<ActiveRow> & { slug: string; fm: Record<string, unknown> }): ActiveRow => ({
  version_id: 'v-1',
  content_hash: 'h',
  slug: over.slug,
  type: 'experience',
  title: over.slug,
  url: null,
  frontmatter: over.fm,
  body: 'body',
});

const goodRows: ActiveRow[] = [
  {
    version_id: 'v-1',
    content_hash: 'h',
    slug: 'profile',
    type: 'profile',
    title: 'Sam Real',
    url: null,
    frontmatter: {
      type: 'profile',
      title: 'Sam Real',
      name: 'Sam Real',
      tagline: 'Engineer',
      email: 'sam@example.com',
      links: { github: 'https://example.com/g', linkedin: 'https://example.com/l' },
      example_questions: ['a?', 'b?', 'c?'],
    },
    body: 'b',
  },
  experienceRow({
    slug: 'old',
    fm: { type: 'experience', title: 'Old', company: 'Old', role: 'R', start: '2018-01', end: '2019-01', anchor: 'experience-old', summary: 's' },
  }),
  experienceRow({
    slug: 'new',
    fm: { type: 'experience', title: 'New', company: 'New', role: 'R', start: '2020-01', end: null, anchor: 'experience-new', summary: 's' },
  }),
];

/** A fake reader that records its calls and the abort signal it was given. */
function fakeRead(result: ActiveRow[] | Error | 'hang'): NonNullable<LoadDeps['read']> & { queries: number; signals: AbortSignal[] } {
  const fn = ((signal: AbortSignal) => {
    fn.queries += 1;
    fn.signals.push(signal);
    if (result === 'hang') return new Promise<ActiveRow[]>(() => undefined);
    if (result instanceof Error) return Promise.reject(result);
    return Promise.resolve(result);
  }) as unknown as NonNullable<LoadDeps['read']> & { queries: number; signals: AbortSignal[] };
  fn.queries = 0;
  fn.signals = [];
  return fn;
}

const quiet = () => vi.fn<(message: string) => void>();
const LOCAL = {} as NodeJS.ProcessEnv;
const DEPLOY = { VERCEL: '1' } as NodeJS.ProcessEnv;
const messages = (warn: ReturnType<typeof quiet>) => warn.mock.calls.map((c) => c[0]);

afterEach(() => vi.restoreAllMocks());

/** A data/personal/corpus that is the example corpus under another name. */
const personalCorpus = () => {
  const corpus = join(mkdtempSync(join(tmpdir(), 'personal-')), 'corpus');
  cpSync(join(import.meta.dirname, '../../../../data/example/corpus'), corpus, { recursive: true });
  const profile = join(corpus, 'profile.md');
  writeFileSync(profile, readFileSync(profile, 'utf8').replaceAll('Alex Example', 'Sam Local'));
  return corpus;
};

describe('local build: data/personal, else the example (spec 7.6)', () => {
  it('local with data/personal reads it and warns once', async () => {
    const warn = quiet();
    const content = await loadReal({ warn, env: LOCAL, personalDir: personalCorpus() });
    expect(content.profile.name).toBe('Sam Local');
    expect(content.experience.map((e) => e.company)).toEqual(['Acme', 'Globex']);
    expect(content.versionId).toBeNull();
    expect(messages(warn)).toEqual(['using data/personal/corpus']);
  });

  it('local without data/personal reads the example and warns once', async () => {
    const warn = quiet();
    const content = await loadSiteContent({ warn, env: LOCAL });
    expect(content.profile.name).toBe('Alex Example');
    expect(content.experience.map((e) => e.company)).toEqual(['Acme', 'Globex']);
    expect(content.skills?.groups.map((g) => g.name)).toEqual(['Languages', 'Frameworks and platforms', 'Practices and tools']);
    expect(content.projects.map((p) => p.anchor)).toEqual(['project-wishlists']);
    expect(messages(warn)).toEqual(['using the example corpus (data/personal/corpus not found)']);
  });

  it('CI without VERCEL follows the local rules, and a database in the env is never read', async () => {
    for (const env of [{ CI: 'true' }, { VERCEL: '0' }, { VERCEL: 'false' }, { CI: 'true', SUPABASE_URL: URL_, SUPABASE_SERVICE_ROLE_KEY: KEY }] as NodeJS.ProcessEnv[]) {
      const read = fakeRead(goodRows);
      const content = await loadSiteContent({ read, warn: quiet(), env });
      expect(content.profile.name).toBe('Alex Example');
      expect(read.queries).toBe(0);
    }
  });

  it('CORPUS_SOURCE in the env is ignored', async () => {
    for (const value of ['example', 'active', 'active-required', 'bogus']) {
      const env = { CORPUS_SOURCE: value } as NodeJS.ProcessEnv;
      expect((await loadReal({ warn: quiet(), env, personalDir: personalCorpus() })).profile.name).toBe('Sam Local');
    }
    await expect(loadSiteContent({ warn: quiet(), env: { ...DEPLOY, CORPUS_SOURCE: 'example' } as NodeJS.ProcessEnv })).rejects.toThrow(/SUPABASE_URL/);
  });

  it('an invalid data/personal fails, naming it: it never falls back to the example', async () => {
    const empty = join(mkdtempSync(join(tmpdir(), 'personal-')), 'corpus');
    mkdirSync(empty);
    await expect(loadReal({ warn: quiet(), env: LOCAL, personalDir: empty })).rejects.toThrow(/data\/personal\/corpus is not a valid corpus/);
  });

  it('resolves the example from any working directory', async () => {
    for (const cwd of [tmpdir(), '/', new URL('.', import.meta.url).pathname]) {
      vi.spyOn(process, 'cwd').mockReturnValue(cwd);
      const content = await loadSiteContent({ warn: quiet(), env: LOCAL });
      expect(content.profile?.name, cwd).toBe('Alex Example');
      vi.restoreAllMocks();
    }
  });
});

describe('the example option (test builds)', () => {
  it('example option wins over data/personal', async () => {
    const content = await loadReal({ example: true, warn: quiet(), env: LOCAL, personalDir: personalCorpus() });
    expect(content.profile.name).toBe('Alex Example');
  });

  it('example option on a deploy build throws', async () => {
    const read = fakeRead(goodRows);
    await expect(loadSiteContent({ example: true, read, warn: quiet(), env: DEPLOY })).rejects.toThrow(/refused on a deploy build/);
    expect(read.queries).toBe(0);
  });
});

describe('deploy build: the active corpus or a failed build (spec 7.6)', () => {
  it('deploy build without SUPABASE_URL fails naming it', async () => {
    const load = (env: NodeJS.ProcessEnv) => loadReal({ warn: quiet(), env: { ...DEPLOY, ...env }, personalDir: personalCorpus() });
    await expect(load({})).rejects.toThrow(/SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY not set/);
    await expect(load({ SUPABASE_URL: URL_ } as NodeJS.ProcessEnv)).rejects.toThrow(/^deploy build: SUPABASE_SERVICE_ROLE_KEY not set$/);
    await expect(load({ SUPABASE_SERVICE_ROLE_KEY: KEY } as NodeJS.ProcessEnv)).rejects.toThrow(/^deploy build: SUPABASE_URL not set$/);
  });

  it('deploy build with no active rows fails', async () => {
    await expect(loadReal({ read: fakeRead([]), warn: quiet(), env: DEPLOY, personalDir: personalCorpus() })).rejects.toThrow(/no active corpus version/);
  });

  it('deploy build with no active rows names the publish command with its flags', async () => {
    await expect(loadReal({ read: fakeRead([]), warn: quiet(), env: DEPLOY, personalDir: personalCorpus() })).rejects.toThrow('npm run corpus -- publish --target prod --evals all|none|pick');
  });

  it('maps the rows through the shared validators, sorted, with the version id', async () => {
    const warn = quiet();
    const content = await loadSiteContent({ read: fakeRead(goodRows), warn, env: DEPLOY });
    expect(content.profile?.name).toBe('Sam Real');
    expect(content.experience.map((e) => e.company)).toEqual(['New', 'Old']);
    expect(content.skills).toBeNull();
    expect(content.projects).toEqual([]);
    expect(content.versionId).toBe('v-1');
    expect(warn).not.toHaveBeenCalled();
  });

  it('fails on an invalid corpus', async () => {
    const badRows = [...goodRows, experienceRow({ slug: 'bad', fm: { type: 'experience', title: 'Bad', company: 'Bad' } })];
    await expect(loadSiteContent({ read: fakeRead(badRows), warn: quiet(), env: DEPLOY })).rejects.toThrow(/not a valid corpus.*bad/s);
  });

  it('fails on a query error without putting the URL or the key in the message or a warning', async () => {
    const boom = Object.assign(new Error(`Invalid API key ${KEY} at ${URL_}`), { code: 'PGRST301' });
    const warn = quiet();
    const env = { ...DEPLOY, SUPABASE_URL: URL_, SUPABASE_SERVICE_ROLE_KEY: KEY } as NodeJS.ProcessEnv;
    const caught = await loadSiteContent({ read: fakeRead(boom), warn, env }).catch((e: unknown) => e as Error);
    expect((caught as Error).message).toMatch(/could not read the active corpus \(PGRST301\)/);
    expect((caught as Error).message).not.toMatch(/TESTKEY|proj-ref|supabase\.co/);
    expect(warn).not.toHaveBeenCalled();
  });

  it('times out a hanging query instead of hanging the build, and aborts it', async () => {
    const read = fakeRead('hang');
    await expect(loadSiteContent({ read, warn: quiet(), env: DEPLOY, timeoutMs: 20 })).rejects.toThrow(/timed out/);
    expect(read.signals[0]?.aborted).toBe(true);
  });
});

describe('resolveSiteUrl', () => {
  it('prefers SITE_URL, then the Vercel production host, then the deployment host; strips a trailing slash', () => {
    expect(resolveSiteUrl({ SITE_URL: 'https://tan.dev/' } as NodeJS.ProcessEnv)).toBe('https://tan.dev');
    expect(resolveSiteUrl({ VERCEL_PROJECT_PRODUCTION_URL: 'p.vercel.app', VERCEL_URL: 'd.vercel.app' } as NodeJS.ProcessEnv)).toBe('https://p.vercel.app');
    expect(resolveSiteUrl({ VERCEL_URL: 'd.vercel.app' } as NodeJS.ProcessEnv)).toBe('https://d.vercel.app');
  });
  it('is null when nothing is configured or the value is not an http(s) URL', () => {
    expect(resolveSiteUrl({} as NodeJS.ProcessEnv)).toBeNull();
    expect(resolveSiteUrl({ SITE_URL: 'javascript:alert(1)' } as NodeJS.ProcessEnv)).toBeNull();
    expect(resolveSiteUrl({ SITE_URL: 'not a url' } as NodeJS.ProcessEnv)).toBeNull();
  });
});

describe('the default reader: service-key read over PostgREST', () => {
  const env = { ...DEPLOY, SUPABASE_URL: URL_, SUPABASE_SERVICE_ROLE_KEY: KEY } as NodeJS.ProcessEnv;
  const rest = (rows: unknown, status = 200) => vi.fn(() => Promise.resolve(new Response(JSON.stringify(rows), { status, headers: { 'content-type': 'application/json' } })));

  it('sends the key to SUPABASE_URL, asks for active_corpus ordered by slug, and builds the page from the rows', async () => {
    const fetch = rest(goodRows);
    const content = await loadSiteContent({ fetch, env, warn: quiet() });
    expect(content.profile?.name).toBe('Sam Real');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [input, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    const url = new URL(String(input));
    expect(url.origin).toBe(URL_);
    expect(url.pathname).toBe('/rest/v1/active_corpus');
    expect(url.searchParams.get('order')).toBe('slug.asc');
    expect(new Headers(init.headers).get('apikey')).toBe(KEY);
  });

  it('fails with the error code (never the message) when PostgREST refuses', async () => {
    await expect(loadSiteContent({ fetch: rest({ code: 'PGRST301', message: `bad ${KEY}` }, 401), env, warn: quiet() })).rejects.toThrow(
      /could not read the active corpus \(PGRST301\)$/,
    );
  });

  it('no active version fails the build', async () => {
    await expect(loadSiteContent({ fetch: rest([]), env, warn: quiet() })).rejects.toThrow(/no active corpus version/);
  });
});

describe('loadSiteContentOnce: one load per build', () => {
  it('returns the same promise and queries the database once; the example is cached separately', async () => {
    clearSiteContentCache();
    const read = fakeRead(goodRows);
    const deps = { read, warn: quiet(), env: DEPLOY };
    const [a, b] = await Promise.all([loadSiteContentOnce(deps), loadSiteContentOnce(deps)]);
    expect(b).toBe(a);
    await loadSiteContentOnce(deps);
    expect(read.queries).toBe(1);
    const fixtures = await loadSiteContentOnce({ example: true, warn: quiet(), env: LOCAL });
    expect(fixtures.profile?.name).toBe('Alex Example');
    expect(a.profile?.name).toBe('Sam Real');
    clearSiteContentCache();
  });
});

describe('the default warning', () => {
  it('prints each notice once per process, however often the dev server reloads', async () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await loadSiteContent({ env: LOCAL });
    await loadSiteContent({ env: LOCAL });
    expect(spy.mock.calls).toEqual([['[site content] using the example corpus (data/personal/corpus not found)']]);
  });
});
