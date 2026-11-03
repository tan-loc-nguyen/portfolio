import { afterEach, describe, expect, it, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearSiteContentCache, loadSiteContent as loadReal, loadSiteContentOnce as loadOnceReal, resolveSiteUrl, type ActiveRow, type LoadDeps, type SiteContent, type SqlClient } from './load.server';

// Hermetic: the owner's real data/personal (git-ignored, may exist on this machine) must never change a result here.
const NO_PERSONAL = '/nonexistent/data/personal/corpus';
const loadSiteContent = (source: string | undefined, deps: LoadDeps = {}) => loadReal(source, { personalDir: NO_PERSONAL, ...deps });
const loadSiteContentOnce = (source: string | undefined, deps: LoadDeps = {}) => loadOnceReal(source, { personalDir: NO_PERSONAL, ...deps });

const SECRET_URL = 'postgresql://corpus_reader:hunter2@db.example.invalid:5432/postgres';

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

/** A fake `sql` tagged template client that records whether it was closed. */
function fakeSql(result: ActiveRow[] | Error | 'hang'): SqlClient & { ended: number; queries: number } {
  const fn = (() => {
    fn.queries += 1;
    if (result === 'hang') return new Promise<ActiveRow[]>(() => undefined);
    if (result instanceof Error) return Promise.reject(result);
    return Promise.resolve(result);
  }) as unknown as SqlClient & { ended: number; queries: number };
  fn.ended = 0;
  fn.queries = 0;
  fn.end = () => {
    fn.ended += 1;
    return Promise.resolve();
  };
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
  it('without CORPUS_READER_DATABASE_URL returns FALLBACK and warns', async () => {
    const warn = quiet();
    const content = await loadSiteContent('active', { warn, env: LOCAL });
    expect(content).toEqual(FALLBACK);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('CORPUS_READER_DATABASE_URL');
  });

  it('maps the rows through the shared validators, sorted, with the version id', async () => {
    const sql = fakeSql(goodRows);
    const content = await loadSiteContent('active', { sql, warn: quiet(), env: LOCAL });
    expect(content.profile?.name).toBe('Sam Real');
    expect(content.experience.map((e) => e.company)).toEqual(['New', 'Old']);
    expect(content.skills).toBeNull();
    expect(content.projects).toEqual([]);
    expect(content.versionId).toBe('v-1');
    expect(sql.ended).toBe(1);
  });

  it('an empty result (no active version) falls back with a warning locally', async () => {
    const sql = fakeSql([]);
    const warn = quiet();
    expect(await loadSiteContent('active', { sql, warn, env: LOCAL })).toEqual(FALLBACK);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(sql.ended).toBe(1);
  });

  const badRows = [...goodRows, experienceRow({ slug: 'bad', fm: { type: 'experience', title: 'Bad', company: 'Bad' } })];

  it('a validation failure throws in CI and on Vercel', async () => {
    for (const env of [CI, { VERCEL: '1' } as NodeJS.ProcessEnv]) {
      const sql = fakeSql(badRows);
      await expect(loadSiteContent('active', { sql, warn: quiet(), env })).rejects.toThrow(/not a valid corpus.*bad/s);
      expect(sql.ended).toBe(1);
    }
  });

  it('a validation failure falls back locally, loudly', async () => {
    const warn = quiet();
    const content = await loadSiteContent('active', { sql: fakeSql(badRows), warn, env: LOCAL });
    expect(content).toEqual(FALLBACK);
    expect(warn.mock.calls[0]?.[0]).toMatch(/not a valid corpus/);
  });

  it('a query error throws in CI and falls back locally; the connection is closed either way', async () => {
    const boom = Object.assign(new Error(`connect ECONNREFUSED ${SECRET_URL}`), { code: 'ECONNREFUSED' });
    const sqlCi = fakeSql(boom);
    await expect(loadSiteContent('active', { sql: sqlCi, warn: quiet(), env: CI })).rejects.toThrow(/ECONNREFUSED/);
    expect(sqlCi.ended).toBe(1);

    const sqlLocal = fakeSql(boom);
    const warn = quiet();
    expect(await loadSiteContent('active', { sql: sqlLocal, warn, env: LOCAL })).toEqual(FALLBACK);
    expect(sqlLocal.ended).toBe(1);
    expect(warn).toHaveBeenCalled();
  });

  it('never puts the connection string or credentials in a thrown message or a warning', async () => {
    const boom = Object.assign(new Error(`password authentication failed for ${SECRET_URL}`), { code: '28P01' });
    const warn = quiet();
    const env = { ...CI, CORPUS_READER_DATABASE_URL: SECRET_URL } as NodeJS.ProcessEnv;
    const caught = await loadSiteContent('active', { sql: fakeSql(boom), warn, env }).catch((e: unknown) => e as Error);
    expect(String((caught as Error).message)).not.toMatch(/hunter2|postgres|corpus_reader|db\.example/);
    await loadSiteContent('active', { sql: fakeSql(boom), warn, env: { ...LOCAL, CORPUS_READER_DATABASE_URL: SECRET_URL } as NodeJS.ProcessEnv });
    for (const call of warn.mock.calls) expect(String(call[0])).not.toMatch(/hunter2|postgres|corpus_reader|db\.example/);
  });

  it('times out a hanging query instead of hanging the build', async () => {
    const sql = fakeSql('hang');
    await expect(loadSiteContent('active', { sql, warn: quiet(), env: CI, timeoutMs: 20 })).rejects.toThrow(/timed out/);
    expect(sql.ended).toBe(1);
  });

  it('a connection that fails to close does not mask the result', async () => {
    const sql = fakeSql(goodRows);
    sql.end = () => Promise.reject(new Error('close failed'));
    const content = await loadSiteContent('active', { sql, warn: quiet(), env: LOCAL });
    expect(content.profile?.name).toBe('Sam Real');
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
    const content = await loadSiteContent('active', { sql: fakeSql(new Error('boom')), warn: quiet(), env: LOCAL });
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
      await expect(loadSiteContent(undefined, { warn: quiet(), env: e })).rejects.toThrow(/active-required.*CORPUS_READER_DATABASE_URL/);
      await expect(loadSiteContent(undefined, { sql: fakeSql([]), warn: quiet(), env: e })).rejects.toThrow(/active-required.*no active corpus version/);
      expect((await loadSiteContent(undefined, { sql: fakeSql(goodRows), warn: quiet(), env: e })).profile?.name).toBe('Sam Real');
    }
  });

  it('refuses the example-profile fallback of an explicit `active` (no data/personal on a builder)', async () => {
    for (const env of [CI, VERCEL]) {
      await expect(loadSiteContent('active', { warn: quiet(), env })).rejects.toThrow(/refuse the example profile.*active-required/);
      await expect(loadSiteContent('active', { sql: fakeSql([]), warn: quiet(), env })).rejects.toThrow(/refuse the example profile/);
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

describe('the postgres client (pooler-safe)', () => {
  it('is created with prepare:false, one connection and timeouts (transaction-mode poolers reject prepared statements)', async () => {
    const connect = vi.fn<(url: string, options: Record<string, unknown>) => SqlClient>(() => fakeSql(goodRows));
    const env = { ...LOCAL, CORPUS_READER_DATABASE_URL: SECRET_URL } as NodeJS.ProcessEnv;
    await loadSiteContent('active', { connect, env, warn: quiet() });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect.mock.calls[0]?.[0]).toBe(SECRET_URL);
    expect(connect.mock.calls[0]?.[1]).toMatchObject({ prepare: false, max: 1 });
  });
});

describe('loadSiteContentOnce: one query per source per build', () => {
  it('returns the same promise and queries the database once; sources are cached separately', async () => {
    clearSiteContentCache();
    const sql = fakeSql(goodRows);
    const deps = { sql, warn: quiet(), env: LOCAL };
    const [a, b] = await Promise.all([loadSiteContentOnce('active', deps), loadSiteContentOnce('active', deps)]);
    expect(b).toBe(a);
    await loadSiteContentOnce('active', deps);
    expect(sql.queries).toBe(1);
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
    expect(warn.mock.calls[0]?.[0]).toContain('CORPUS_READER_DATABASE_URL');
    await expect(loadSiteContent('bogus', { warn: quiet(), env: LOCAL })).rejects.toThrow(/unknown CORPUS_SOURCE.*active-required/);
  });

  it("CI=false and CI=0 are not strict", async () => {
    const bad = [...goodRows, experienceRow({ slug: 'bad', fm: { type: 'experience', title: 'Bad', company: 'Bad' } })];
    for (const ci of ['false', '0', 'FALSE']) {
      const content = await loadSiteContent('active', { sql: fakeSql(bad), warn: quiet(), env: { CI: ci } as NodeJS.ProcessEnv });
      expect(content).toEqual(FALLBACK);
    }
  });

  it('CORPUS_SOURCE=active-required fails the build instead of shipping the fallback', async () => {
    const env = { ...LOCAL, CORPUS_SOURCE: 'active-required' } as NodeJS.ProcessEnv;
    await expect(loadSiteContent(undefined, { warn: quiet(), env })).rejects.toThrow(/active-required.*CORPUS_READER_DATABASE_URL/);
    const sql = fakeSql([]);
    await expect(loadSiteContent(undefined, { sql, warn: quiet(), env })).rejects.toThrow(/active-required.*no active corpus version/);
    expect(sql.ended).toBe(1);
    // a good corpus still loads
    expect((await loadSiteContent(undefined, { sql: fakeSql(goodRows), warn: quiet(), env })).profile?.name).toBe('Sam Real');
  });

  it('plain `active` (or empty) keeps the legitimate pre-launch fallback with a warning', async () => {
    for (const source of ['active', '']) {
      const warn = quiet();
      const env = { ...LOCAL, CORPUS_SOURCE: source } as NodeJS.ProcessEnv;
      expect(await loadSiteContent(undefined, { warn, env })).toEqual(FALLBACK);
      expect(await loadSiteContent(undefined, { sql: fakeSql([]), warn, env })).toEqual(FALLBACK);
    }
  });

  it('active-required is also strict for a database error (like CI/VERCEL), locally too', async () => {
    const env = { ...LOCAL, CORPUS_SOURCE: 'active-required' } as NodeJS.ProcessEnv;
    const boom = Object.assign(new Error('boom'), { code: 'ECONNREFUSED' });
    await expect(loadSiteContent(undefined, { sql: fakeSql(boom), warn: quiet(), env })).rejects.toThrow(/could not read the active corpus/);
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
