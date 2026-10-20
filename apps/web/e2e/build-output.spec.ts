import { expect, test } from '@playwright/test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The webServer built the site first (playwright.config.ts), so these read the real production output.
const CLIENT = fileURLToPath(new URL('../build/client/', import.meta.url));
const html = () => readFileSync(join(CLIENT, 'index.html'), 'utf8');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

test.describe('prerendered output (D22)', () => {
  test('index.html is real HTML with lang, title, viewport and the inline theme script before any stylesheet', () => {
    expect(existsSync(join(CLIENT, 'index.html'))).toBe(true);
    const h = html();
    expect(h).toMatch(/<html[^>]*\blang="en"/);
    expect(h).toMatch(/<title>[^<]+<\/title>/);
    expect(h).toMatch(/<meta[^>]*name="viewport"/);
    expect(h).toMatch(/<meta[^>]*name="color-scheme"[^>]*content="light dark"/);
    expect(h).toContain('<h1');
    const script = h.indexOf('dataset.theme');
    expect(script).toBeGreaterThan(-1);
    expect(script).toBeLessThan(h.indexOf('</head>'));
    const sheet = h.indexOf('rel="stylesheet"');
    expect(sheet).toBeGreaterThan(-1);
    expect(script).toBeLessThan(sheet);
  });

  test('preloads exactly the two fonts used above the fold, as woff2, crossorigin', () => {
    const head = html().slice(0, html().indexOf('</head>'));
    const preloads = [...head.matchAll(/<link[^>]*rel="preload"[^>]*>/g)].map((m) => m[0]).filter((l) => l.includes('as="font"'));
    expect(preloads).toHaveLength(2);
    for (const link of preloads) {
      expect(link).toContain('type="font/woff2"');
      expect(link).toMatch(/crossorigin/i);
    }
    expect(preloads.join('\n')).toContain('/fonts/vt323-latin-400-normal.woff2');
    expect(preloads.join('\n')).toContain('/fonts/atkinson-hyperlegible-mono-latin-400-normal.woff2');
  });

  test('self-hosts the fonts: files exist, licences ship, @font-face swaps, no font CDN is referenced', () => {
    for (const f of ['vt323-latin-400-normal.woff2', 'atkinson-hyperlegible-mono-latin-400-normal.woff2', 'atkinson-hyperlegible-mono-latin-700-normal.woff2', 'LICENSES.md'])
      expect(existsSync(join(CLIENT, 'fonts', f)), f).toBe(true);
    expect(readFileSync(join(CLIENT, 'fonts/LICENSES.md'), 'utf8')).toContain('SIL OPEN FONT LICENSE Version 1.1');
    const css = walk(join(CLIENT, 'assets')).filter((p) => p.endsWith('.css')).map((p) => readFileSync(p, 'utf8')).join('\n');
    expect(css).toMatch(/font-display:\s*swap/);
    expect(css).toContain('VT323');
    expect(css).toContain('Atkinson Hyperlegible Mono');
    const everything = walk(CLIENT).filter((p) => /\.(html|css|js)$/.test(p)).map((p) => readFileSync(p, 'utf8')).join('\n');
    expect(everything).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
  });

  // Task 10.1 adds the CI version of this scan.
  test('contains no secret names or key shapes', () => {
    const FORBIDDEN = [/ANTHROPIC/i, /SERVICE_ROLE/i, /sk-ant/i, /IP_HASH_SALT/, /CORPUS_READER/, /VERCEL_DEPLOY_HOOK/, /postgres(ql)?:\/\//];
    const offenders: string[] = [];
    for (const path of walk(CLIENT)) {
      if (/\.(woff2?|png|jpg|ico)$/.test(path)) continue;
      const text = readFileSync(path, 'utf8');
      for (const re of FORBIDDEN) if (re.test(text)) offenders.push(`${path.slice(CLIENT.length)} matches ${re}`);
    }
    expect(offenders).toEqual([]);
  });

  // D28: `postgres` and `@portfolio/shared/node` are imported by load.server.ts only. React Router drops .server modules
  // from the client build; this proves it on the real output. The control reads the package's own source, so the
  // markers are known to be real identifiers of the library (a typo would otherwise make the absence check vacuous).
  test('the postgres client and the corpus reader never reach the client output', () => {
    const PKG = fileURLToPath(new URL('../node_modules/postgres/src/', import.meta.url));
    const MARKERS = ['PostgresError', 'CONNECTION_DESTROYED', 'CONNECT_TIMEOUT', 'UNDEFINED_VALUE', 'MAX_PARAMETERS_EXCEEDED', 'NOT_TAGGED_CALL'];
    const pkgSource = walk(PKG).map((p) => readFileSync(p, 'utf8')).join('\n');
    for (const marker of MARKERS) expect(pkgSource, `control: ${marker} is in the postgres package`).toContain(marker);

    const client = walk(CLIENT)
      .filter((p) => /\.(html|js|css|data|json)$/.test(p))
      .map((p) => ({ p, text: readFileSync(p, 'utf8') }));
    expect(client.length).toBeGreaterThan(3);
    const offenders: string[] = [];
    for (const { p, text } of client)
      for (const marker of [...MARKERS, 'active_corpus', 'parseCorpusDir', 'public.active', 'statement_timeout'])
        if (text.includes(marker)) offenders.push(`${p.slice(CLIENT.length)} contains ${marker}`);
    expect(offenders).toEqual([]);
  });
});
