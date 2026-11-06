import { afterEach, describe, expect, it, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearSiteContentCache, loadSiteContent as loadReal, loadSiteContentOnce as loadOnceReal, resolveSiteUrl, type ActiveRow, type LoadDeps, type SiteContent } from './load.server';

// Hermetic: the owner's real data/personal (git-ignored, may exist on this machine) must never change a result here.
const NO_PERSONAL = '/nonexistent/data/personal/corpus';
const loadSiteContent = (source: string | undefined, deps: LoadDeps = {}) => loadReal(source, { personalDir: NO_PERSONAL, ...deps });
const loadSiteContentOnce = (source: string | undefined, deps: LoadDeps = {}) => loadOnceReal(source, { personalDir: NO_PERSONAL, ...deps });

const URL_ = 'https://proj-ref.supabase.co';
const KEY = 'sb_publishable_TESTKEY0123456789';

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
const LOCAL = { CI: '', VERCEL: '' } as NodeJS.ProcessEnv;
const CI = { CI: 'true' } as NodeJS.ProcessEnv;

afterEach(() => vi.restoreAllMocks());

// What the fallback page is (D29, D34): the profile of the example corpus alone, no sections, no version.
const example = await loadSiteContent('example', { warn: quiet(), env: LOCAL });
const FALLBACK: SiteContent = { profile: example.profile, experience: [], skills: null, projects: [], versionId: null };

describe('loadSiteContent: example', () => {
  it('reads the fictional example corpus: 1 profile, 2 experience (newest first), skills, 1 project', async () => {
    const content = await loadSiteContent('example', { warn: quiet(), env: LOCAL });
    expect(content.profile?.name).toBe('Alex Example');
    expect(content.experience.map((e) => e.company)).toEqual(['Acme', 'Globex']);
    expect(content.skills?.groups.map((g) => g.name)).toEqual(['Languages', 'Frontend', 'Backend and data', 'Infrastructure']);
    expect(content.projects.map((p) => p.anchor)).toEqual(['project-wishlists']);
    expect(content.versionId).toBeNull();
  });

  it('uses CORPUS_SOURCE=example from the environment when no source is passed', async () => {
    const content = await loadSiteContent(undefined, { warn: quiet(), env: { ...LOCAL, CORPUS_SOURCE: 'example' } as NodeJS.ProcessEnv });
    expect(content.profile?.name).toBe('Alex Example');
  });
});

describe('loadSiteContent: active', () => {
  it('without SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY returns FALLBACK and warns, naming what is missing', async () => {
    const warn = quiet();
    expect(await loadSiteContent('active', { warn, env: LOCAL })).toEqual(FALLBACK);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY');
    const onlyUrl = quiet();
    await loadSiteContent('active', { warn: onlyUrl, env: { ...LOCAL, SUPABASE_URL: URL_ } as NodeJS.ProcessEnv });
    expect(onlyUrl.mock.calls[0]?.[0]).toMatch(/^SUPABASE_PUBLISHABLE_KEY is not set/);
  });

  it('maps the rows through the shared validators, sorted, with the version id', async () => {
    const read = fakeRead(goodRows);
    const content = await loadSiteContent('active', { read, warn: quiet(), env: LOCAL });
    expect(content.profile?.name).toBe('Sam Real');
    expect(content.experience.map((e) => e.company)).toEqual(['New', 'Old']);
    expect(content.skills).toBeNull();
    expect(content.projects).toEqual([]);
    expect(content.versionId).toBe('v-1');
  });

  it('an empty result (no active version) falls back with a warning locally', async () => {
    const read = fakeRead([]);
    const warn = quiet();
    expect(await loadSiteContent('active', { read, warn, env: LOCAL })).toEqual(FALLBACK);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  const badRows = [...goodRows, experienceRow({ slug: 'bad', fm: { type: 'experience', title: 'Bad', company: 'Bad' } })];

  it('a validation failure throws in CI and on Vercel', async () => {
    for (const env of [CI, { VERCEL: '1' } as NodeJS.ProcessEnv]) {
      const read = fakeRead(badRows);
      await expect(loadSiteContent('active', { read, warn: quiet(), env })).rejects.toThrow(/not a valid corpus.*bad/s);
    }
  });

  it('a validation failure falls back locally, loudly', async () => {
    const warn = quiet();
    const content = await loadSiteContent('active', { read: fakeRead(badRows), warn, env: LOCAL });
    expect(content).toEqual(FALLBACK);
    expect(warn.mock.calls[0]?.[0]).toMatch(/not a valid corpus/);
  });

  it('a query error throws in CI and falls back locally', async () => {
    const boom = Object.assign(new Error(`connect ECONNREFUSED ${URL_}`), { code: 'ECONNREFUSED' });
    await expect(loadSiteContent('active', { read: fakeRead(boom), warn: quiet(), env: CI })).rejects.toThrow(/ECONNREFUSED/);
    const warn = quiet();
    expect(await loadSiteContent('active', { read: fakeRead(boom), warn, env: LOCAL })).toEqual(FALLBACK);
    expect(warn).toHaveBeenCalled();
  });

  it('never puts the URL or the key in a thrown message or a warning', async () => {
    const boom = Object.assign(new Error(`Invalid API key ${KEY} at ${URL_}`), { code: 'PGRST301' });
    const warn = quiet();
    const env = { ...CI, SUPABASE_URL: URL_, SUPABASE_PUBLISHABLE_KEY: KEY } as NodeJS.ProcessEnv;
    const caught = await loadSiteContent('active', { read: fakeRead(boom), warn, env }).catch((e: unknown) => e as Error);
    expect(String((caught as Error).message)).not.toMatch(/TESTKEY|proj-ref|supabase\.co/);
    await loadSiteContent('active', { read: fakeRead(boom), warn, env: { ...LOCAL, SUPABASE_URL: URL_, SUPABASE_PUBLISHABLE_KEY: KEY } as NodeJS.ProcessEnv });
    for (const call of warn.mock.calls) expect(String(call[0])).not.toMatch(/TESTKEY|proj-ref|supabase\.co/);
  });

  it('times out a hanging query instead of hanging the build, and aborts it', async () => {
    const read = fakeRead('hang');
    await expect(loadSiteContent('active', { read, warn: quiet(), env: CI, timeoutMs: 20 })).rejects.toThrow(/timed out/);
    expect(read.signals[0]?.aborted).toBe(true);
  });
});

describe('the fallback page (D29, D34): no person is written into the code', () => {
  const profileMd = (name: string) => `---\ntype: profile\ntitle: ${name}\nname: ${name}\ntagline: Hello.\nemail: me@example.org\nlinks:\n  github: https://example.org/g\n  linkedin: https://example.org/l\nexample_questions:\n  - a?\n  - b?\n  - c?\n---\nBody.\n`;
  const personalWith = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'personal-'));
    const corpus = join(dir, 'corpus');
    mkdirSync(corpus);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(corpus, name), text);
    return corpus;
  };

  it('is the profile alone of the example corpus when there is no data/personal: hero and contact, no version', () => {
    expect(FALLBACK.profile.name).toBe('Alex Example');
    expect(FALLBACK.experience).toEqual([]);
    expect(FALLBACK.skills).toBeNull();
    expect(FALLBACK.projects).toEqual([]);
    expect(FALLBACK.versionId).toBeNull();
  });

  it('says which profile it shows: the example one gets a hint to create data/personal', async () => {
    const warn = quiet();
    await loadSiteContent('active', { warn, env: LOCAL });
    expect(warn.mock.calls.map((c) => c[0]).join('\n')).toMatch(/cp -r data\/example data\/personal/);
  });

  it('is the profile of data/personal/corpus when the owner has one, and then needs no hint', async () => {
    const warn = quiet();
    const content = await loadReal('active', { warn, env: LOCAL, personalDir: personalWith({ 'profile.md': profileMd('Sam Real'), 'how-i-work.md': '---\ntype: how-i-work\ntitle: How\n---\nText.\n' }) });
    expect(content).toEqual({ profile: expect.objectContaining({ name: 'Sam Real', email: 'me@example.org' }), experience: [], skills: null, projects: [], versionId: null });
    expect(warn.mock.calls.map((c) => c[0]).join('\n')).not.toMatch(/example profile/);
  });

  it('fails, naming the file, when data/personal/corpus exists without a profile (it never falls back to the example silently)', async () => {
    await expect(loadReal('active', { warn: quiet(), env: LOCAL, personalDir: personalWith({}) })).rejects.toThrow(/data\/personal\/corpus has no profile\.md.*content:check/);
  });

  it('the same fallback serves a database that is down, outside CI', async () => {
    const content = await loadSiteContent('active', { read: fakeRead(new Error('boom')), warn: quiet(), env: LOCAL });
    expect(content).toEqual(FALLBACK);
  });
});

describe('CI and Vercel never publish the example person', () => {
  const VERCEL = { VERCEL: '1' } as NodeJS.ProcessEnv;
  const personal = () => {
    const dir = mkdtempSync(join(tmpdir(), 'personal-'));
    mkdirSync(join(dir, 'corpus'));
    writeFileSync(join(dir, 'corpus', 'profile.md'), readFileSync(join(import.meta.dirname, '../../../../data/example/corpus/profile.md'), 'utf8').replaceAll('Alex Example', 'Sam Real'));
    return join(dir, 'corpus');
  };

  it.each([[CI], [VERCEL]])('refuses CORPUS_SOURCE=example, naming active-required', async (env) => {
    await expect(loadSiteContent('example', { warn: quiet(), env })).rejects.toThrow(/refused on CI and Vercel.*active-required/);
    await expect(loadSiteContent(undefined, { warn: quiet(), env: { ...env, CORPUS_SOURCE: 'example' } as NodeJS.ProcessEnv })).rejects.toThrow(/active-required/);
  });

  it.each([[CI], [VERCEL]])('an unset or empty CORPUS_SOURCE behaves as active-required', async (env) => {
    for (const source of [undefined, '']) {
      const e = { ...env, ...(source !== undefined && { CORPUS_SOURCE: source }) } as NodeJS.ProcessEnv;
      await expect(loadSiteContent(undefined, { warn: quiet(), env: e })).rejects.toThrow(/active-required.*SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY/);
      await expect(loadSiteContent(undefined, { read: fakeRead([]), warn: quiet(), env: e })).rejects.toThrow(/active-required.*no active corpus version/);
      expect((await loadSiteContent(undefined, { read: fakeRead(goodRows), warn: quiet(), env: e })).profile?.name).toBe('Sam Real');
    }
  });

  it('refuses the example-profile fallback of an explicit `active` (no data/personal on a builder)', async () => {
    for (const env of [CI, VERCEL]) {
      await expect(loadSiteContent('active', { warn: quiet(), env })).rejects.toThrow(/refuse the example profile.*active-required/);
      await expect(loadSiteContent('active', { read: fakeRead([]), warn: quiet(), env })).rejects.toThrow(/refuse the example profile/);
    }
  });

  it('still allows the fallback of the owner\'s own data/personal, and a local build is unchanged', async () => {
    const content = await loadReal('active', { warn: quiet(), env: CI, personalDir: personal() });
    expect(content.profile.name).toBe('Sam Real');
    expect(await loadSiteContent(undefined, { warn: quiet(), env: LOCAL })).toEqual(FALLBACK);
  });

  it('CI=false and VERCEL=0 do not count as a platform', async () => {
    for (const env of [{ CI: 'false' }, { VERCEL: '0' }] as NodeJS.ProcessEnv[]) {
      expect((await loadSiteContent('example', { warn: quiet(), env })).profile.name).toBe('Alex Example');
    }
  });
});

describe('CORPUS_SOURCE=fixtures was renamed example (D34)', () => {
  it('fails fast and names the new value, from the argument and from the environment', async () => {
    await expect(loadSiteContent('fixtures', { warn: quiet() })).rejects.toThrow(/renamed.*CORPUS_SOURCE=example/);
    await expect(loadSiteContent(undefined, { warn: quiet(), env: { CORPUS_SOURCE: 'fixtures' } as NodeJS.ProcessEnv })).rejects.toThrow(/CORPUS_SOURCE=example/);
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

describe('the default reader: publishable-key read over PostgREST', () => {
  const env = { ...LOCAL, SUPABASE_URL: URL_, SUPABASE_PUBLISHABLE_KEY: KEY } as NodeJS.ProcessEnv;
  const rest = (rows: unknown, status = 200) => vi.fn(() => Promise.resolve(new Response(JSON.stringify(rows), { status, headers: { 'content-type': 'application/json' } })));

  it('sends the key to SUPABASE_URL, asks for active_corpus ordered by slug, and builds the page from the rows', async () => {
    const fetch = rest(goodRows);
    const content = await loadSiteContent('active', { fetch, env, warn: quiet() });
    expect(content.profile?.name).toBe('Sam Real');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [input, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    const url = new URL(String(input));
    expect(url.origin).toBe(URL_);
    expect(url.pathname).toBe('/rest/v1/active_corpus');
    expect(url.searchParams.get('order')).toBe('slug.asc');
    expect(new Headers(init.headers).get('apikey')).toBe(KEY);
  });

  it('refuses a secret or service key, in every mode, before any request', async () => {
    const jwt = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url')}.sig`;
    for (const key of ['sb_secret_abcdefghij', jwt]) {
      for (const base of [LOCAL, CI]) {
        const fetch = rest([]);
        const e = { ...base, SUPABASE_URL: URL_, SUPABASE_PUBLISHABLE_KEY: key } as NodeJS.ProcessEnv;
        const caught = await loadSiteContent('active', { fetch, env: e, warn: quiet() }).catch((x: unknown) => x as Error);
        expect(String((caught as Error).message)).toMatch(/secret \(service\) key/);
        expect(String((caught as Error).message)).not.toContain(key);
        expect(fetch).not.toHaveBeenCalled();
      }
    }
  });

  it('fails with the error code (never the message) when PostgREST refuses', async () => {
    const e = { ...env, CI: 'true' } as NodeJS.ProcessEnv;
    await expect(loadSiteContent('active', { fetch: rest({ code: 'PGRST301', message: `bad ${KEY}` }, 401), env: e, warn: quiet() })).rejects.toThrow(
      /could not read the active corpus \(PGRST301\)$/,
    );
  });

  it('no active version: active-required fails, plain active falls back', async () => {
    const required = { ...env, CORPUS_SOURCE: 'active-required' } as NodeJS.ProcessEnv;
    await expect(loadSiteContent(undefined, { fetch: rest([]), env: required, warn: quiet() })).rejects.toThrow(/no active corpus version/);
    expect(await loadSiteContent('active', { fetch: rest([]), env, warn: quiet() })).toEqual(FALLBACK);
  });
});

describe('loadSiteContentOnce: one query per source per build', () => {
  it('returns the same promise and queries the database once; sources are cached separately', async () => {
    clearSiteContentCache();
    const read = fakeRead(goodRows);
    const deps = { read, warn: quiet(), env: LOCAL };
    const [a, b] = await Promise.all([loadSiteContentOnce('active', deps), loadSiteContentOnce('active', deps)]);
    expect(b).toBe(a);
    await loadSiteContentOnce('active', deps);
    expect(read.queries).toBe(1);
    const fixtures = await loadSiteContentOnce('example', deps);
    expect(fixtures.profile?.name).toBe('Alex Example');
    expect(a.profile?.name).toBe('Sam Real');
    clearSiteContentCache();
  });
});

describe('source and strictness switches', () => {
  it('an empty CORPUS_SOURCE means active; an unknown value still throws', async () => {
    const warn = quiet();
    expect(await loadSiteContent(undefined, { warn, env: { ...LOCAL, CORPUS_SOURCE: '' } as NodeJS.ProcessEnv })).toEqual(FALLBACK);
    expect(warn.mock.calls[0]?.[0]).toContain('SUPABASE_PUBLISHABLE_KEY');
    await expect(loadSiteContent('bogus', { warn: quiet(), env: LOCAL })).rejects.toThrow(/unknown CORPUS_SOURCE.*active-required/);
  });

  it("CI=false and CI=0 are not strict", async () => {
    const bad = [...goodRows, experienceRow({ slug: 'bad', fm: { type: 'experience', title: 'Bad', company: 'Bad' } })];
    for (const ci of ['false', '0', 'FALSE']) {
      const content = await loadSiteContent('active', { read: fakeRead(bad), warn: quiet(), env: { CI: ci } as NodeJS.ProcessEnv });
      expect(content).toEqual(FALLBACK);
    }
  });

  it('CORPUS_SOURCE=active-required fails the build instead of shipping the fallback', async () => {
    const env = { ...LOCAL, CORPUS_SOURCE: 'active-required' } as NodeJS.ProcessEnv;
    await expect(loadSiteContent(undefined, { warn: quiet(), env })).rejects.toThrow(/active-required.*SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY/);
    const read = fakeRead([]);
    await expect(loadSiteContent(undefined, { read, warn: quiet(), env })).rejects.toThrow(/active-required.*no active corpus version/);
    // a good corpus still loads
    expect((await loadSiteContent(undefined, { read: fakeRead(goodRows), warn: quiet(), env })).profile?.name).toBe('Sam Real');
  });

  it('plain `active` (or empty) keeps the legitimate pre-launch fallback with a warning', async () => {
    for (const source of ['active', '']) {
      const warn = quiet();
      const env = { ...LOCAL, CORPUS_SOURCE: source } as NodeJS.ProcessEnv;
      expect(await loadSiteContent(undefined, { warn, env })).toEqual(FALLBACK);
      expect(await loadSiteContent(undefined, { read: fakeRead([]), warn, env })).toEqual(FALLBACK);
    }
  });

  it('active-required is also strict for a database error (like CI/VERCEL), locally too', async () => {
    const env = { ...LOCAL, CORPUS_SOURCE: 'active-required' } as NodeJS.ProcessEnv;
    const boom = Object.assign(new Error('boom'), { code: 'ECONNREFUSED' });
    await expect(loadSiteContent(undefined, { read: fakeRead(boom), warn: quiet(), env })).rejects.toThrow(/could not read the active corpus/);
  });

  it('a leftover CORPUS_REQUIRE_ACTIVE fails fast and names the replacement (whatever the source)', async () => {
    for (const source of [undefined, 'example', 'active']) {
      const env = { ...LOCAL, ...(source && { CORPUS_SOURCE: source }), CORPUS_REQUIRE_ACTIVE: '1' } as NodeJS.ProcessEnv;
      await expect(loadSiteContent(undefined, { warn: quiet(), env })).rejects.toThrow(/CORPUS_REQUIRE_ACTIVE was removed.*CORPUS_SOURCE=active-required/);
    }
    // an empty value is "unset": the e2e/CI env files can leave the line blank
    expect(await loadSiteContent(undefined, { warn: quiet(), env: { ...LOCAL, CORPUS_REQUIRE_ACTIVE: '' } as NodeJS.ProcessEnv })).toEqual(FALLBACK);
  });
});

describe('example path', () => {
  it('resolves from any working directory', async () => {
    for (const cwd of [tmpdir(), '/', new URL('.', import.meta.url).pathname]) {
      vi.spyOn(process, 'cwd').mockReturnValue(cwd);
      const content = await loadSiteContent('example', { warn: quiet(), env: LOCAL });
      expect(content.profile?.name, cwd).toBe('Alex Example');
      vi.restoreAllMocks();
    }
  });
});
