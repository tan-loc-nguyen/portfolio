import { afterEach, describe, expect, it, vi } from 'vitest';
import { FALLBACK_CONTENT, loadSiteContent, resolveSiteUrl, type ActiveRow, type SqlClient } from './load.server';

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
function fakeSql(result: ActiveRow[] | Error | 'hang'): SqlClient & { ended: number } {
  const fn = (() => {
    if (result === 'hang') return new Promise<ActiveRow[]>(() => undefined);
    if (result instanceof Error) return Promise.reject(result);
    return Promise.resolve(result);
  }) as unknown as SqlClient & { ended: number };
  fn.ended = 0;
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

describe('loadSiteContent: fixtures', () => {
  it('reads the fictional corpus: 1 profile, 2 experience (newest first), skills, 1 project', async () => {
    const content = await loadSiteContent('fixtures', { warn: quiet() });
    expect(content.profile?.name).toBe('Alex Example');
    expect(content.experience.map((e) => e.company)).toEqual(['Acme', 'Globex']);
    expect(content.skills?.groups.map((g) => g.name)).toEqual(['Languages', 'Frontend', 'Backend and data', 'Infrastructure']);
    expect(content.projects.map((p) => p.anchor)).toEqual(['project-wishlists']);
    expect(content.versionId).toBeNull();
  });

  it('uses CORPUS_SOURCE=fixtures from the environment when no source is passed', async () => {
    const content = await loadSiteContent(undefined, { warn: quiet(), env: { CORPUS_SOURCE: 'fixtures' } as NodeJS.ProcessEnv });
    expect(content.profile?.name).toBe('Alex Example');
  });
});

describe('loadSiteContent: active', () => {
  it('without CORPUS_READER_DATABASE_URL returns FALLBACK_CONTENT and warns', async () => {
    const warn = quiet();
    const content = await loadSiteContent('active', { warn, env: LOCAL });
    expect(content).toEqual(FALLBACK_CONTENT);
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

  it('an empty result (no active version) falls back with a warning, even in CI', async () => {
    for (const env of [LOCAL, CI]) {
      const sql = fakeSql([]);
      const warn = quiet();
      const content = await loadSiteContent('active', { sql, warn, env });
      expect(content).toEqual(FALLBACK_CONTENT);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(sql.ended).toBe(1);
    }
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
    expect(content).toEqual(FALLBACK_CONTENT);
    expect(warn.mock.calls[0]?.[0]).toMatch(/not a valid corpus/);
  });

  it('a query error throws in CI and falls back locally; the connection is closed either way', async () => {
    const boom = Object.assign(new Error(`connect ECONNREFUSED ${SECRET_URL}`), { code: 'ECONNREFUSED' });
    const sqlCi = fakeSql(boom);
    await expect(loadSiteContent('active', { sql: sqlCi, warn: quiet(), env: CI })).rejects.toThrow(/ECONNREFUSED/);
    expect(sqlCi.ended).toBe(1);

    const sqlLocal = fakeSql(boom);
    const warn = quiet();
    expect(await loadSiteContent('active', { sql: sqlLocal, warn, env: LOCAL })).toEqual(FALLBACK_CONTENT);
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

describe('FALLBACK_CONTENT (D29)', () => {
  it('has the owner name, a placeholder email and links, and empty sections', () => {
    expect(FALLBACK_CONTENT.profile?.name).toBe('Tan Nguyen');
    expect(FALLBACK_CONTENT.profile?.email).toBe('hello@example.com');
    expect(FALLBACK_CONTENT.experience).toEqual([]);
    expect(FALLBACK_CONTENT.skills).toBeNull();
    expect(FALLBACK_CONTENT.projects).toEqual([]);
    expect(FALLBACK_CONTENT.versionId).toBeNull();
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
