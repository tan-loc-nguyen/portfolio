import { expect, test } from '@playwright/test';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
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
    // LOCAL_API / cf-connecting-ip: the dev-only functions proxy (dev/functionsDevProxy.ts) must never reach a build.
    const FORBIDDEN = [
      /ANTHROPIC/i, /SERVICE_ROLE/i, /sk-ant/i, /IP_HASH_SALT/, /SUPABASE_PUBLISHABLE_KEY/, /supabase-js/i, /sb_(secret|publishable)_/, /VERCEL_DEPLOY_HOOK/, /postgres(ql)?:\/\//,
      /LOCAL_API/, /cf-connecting-ip/i, /CHAT_DEV_PROXY/, /VITE_CHAT_ENDPOINT/, /CORPUS_REQUIRE_ACTIVE/,
    ];
    const offenders: string[] = [];
    for (const path of walk(CLIENT)) {
      if (/\.(woff2?|png|jpg|ico)$/.test(path)) continue;
      const text = readFileSync(path, 'utf8');
      for (const re of FORBIDDEN) if (re.test(text)) offenders.push(`${path.slice(CLIENT.length)} matches ${re}`);
    }
    expect(offenders).toEqual([]);
  });

  // The dev-only proxy (LOCAL_API_URL, dev/functionsDevProxy.ts) is a `vite dev` feature: `vite preview` serves the build and forwards nothing.
  test('vite preview has no functions proxy: POST /functions/v1/chat is a 404', async ({ request }) => {
    expect((await request.post('/functions/v1/chat', { data: {} })).status()).toBe(404);
  });

  // D28: supabase-js and `@portfolio/shared/node` are imported by load.server.ts only. React Router drops .server modules
  // from the client build; this proves it on the real output. The control reads the packages' own source, so the
  // markers are known to be real strings of the libraries (a typo would otherwise make the absence check vacuous).
  test('supabase-js and the corpus reader never reach the client output', () => {
    const PKG = realpathSync(fileURLToPath(new URL('../../../tools/corpus/node_modules/@supabase/supabase-js/', import.meta.url)));
    const SOURCES = [
      { file: join(PKG, 'dist/index.mjs'), markers: ['X-Client-Info'] },
      { file: join(PKG, '../postgrest-js/dist/index.mjs'), markers: ['X-Retry-Count', 'application/vnd.pgrst.object+json', 'Accept-Profile'] },
    ];
    for (const { file, markers } of SOURCES) {
      const source = readFileSync(file, 'utf8');
      for (const marker of markers) expect(source, `control: ${marker} is in ${file}`).toContain(marker);
    }

    const client = walk(CLIENT)
      .filter((p) => /\.(html|js|css|data|json)$/.test(p))
      .map((p) => ({ p, text: readFileSync(p, 'utf8') }));
    expect(client.length).toBeGreaterThan(3);
    const offenders: string[] = [];
    for (const { p, text } of client)
      for (const marker of [...SOURCES.flatMap((x) => x.markers), 'active_corpus', 'parseCorpusDir', 'public.active', 'SUPABASE_PUBLISHABLE_KEY'])
        if (text.includes(marker)) offenders.push(`${p.slice(CLIENT.length)} contains ${marker}`);
    expect(offenders).toEqual([]);
  });
});

// Task 7.3: /__ui (the UI showcase) is a test route. The production build must not contain it; the showcase build is
// the one place it exists, and even there the home page must not load the dialog library (Task 8.2 lazy-loads the
// Sheet on first open: initial JS stays within budget).
const SHOWCASE = fileURLToPath(new URL('../build-showcase/client/', import.meta.url));

test.describe('the UI showcase route (Task 7.3)', () => {
  test('the production build has no /__ui page and no showcase code; the dialog library is only in the lazy chat chunk', () => {
    expect(existsSync(join(CLIENT, '__ui'))).toBe(false);
    expect(existsSync(join(CLIENT, '__ui.html'))).toBe(false);
    const everything = walk(CLIENT)
      .filter((p) => /\.(html|css|js|data|json)$/.test(p))
      .map((p) => ({ p, text: readFileSync(p, 'utf8') }));
    const offenders = everything.filter(({ text }) => /__ui\b|showcase-marker/.test(text)).map(({ p }) => p.slice(CLIENT.length));
    expect(offenders).toEqual([]);
    // Task 8.2: the Sheet (Radix Dialog) is now part of the chat. It must be in exactly the lazy ChatRoot chunk, never in
    // a chunk index.html loads up front (the budget test in `pnpm size` checks the bytes, this checks the placement).
    const withDialog = everything.filter(({ text }) => text.includes('data-scroll-locked')).map(({ p }) => p.slice(CLIENT.length));
    expect(withDialog).toHaveLength(1);
    expect(withDialog[0]).toMatch(/assets\/ChatRoot-[\w-]+\.js$/);
  });

  test('the initial chunks of / contain neither the dialog library, the chat client nor zod (control: the chat chunk has all three)', () => {
    const MARKERS = ['data-scroll-locked', 'portfolio.chat.session', '$ZodError'];
    const chat = walk(join(CLIENT, 'assets')).find((p) => /ChatRoot-[\w-]+\.js$/.test(p));
    expect(chat, 'the lazy chat chunk exists').toBeTruthy();
    const chatText = readFileSync(chat!, 'utf8');
    for (const m of MARKERS) expect(chatText, `control: ${m} is in the chat chunk`).toContain(m);
    const initial = [...html().matchAll(/(?:href|src)="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]!);
    expect(initial.length).toBeGreaterThan(2);
    for (const path of initial) {
      const text = readFileSync(join(CLIENT, path), 'utf8');
      for (const m of MARKERS) expect(text, `${path} must not contain ${m}`).not.toContain(m);
      expect(path).not.toMatch(/ChatRoot/);
    }
  });

  test('control: the showcase build does contain the page, the marker and the dialog library', () => {
    expect(existsSync(join(SHOWCASE, '__ui/index.html'))).toBe(true);
    const js = walk(join(SHOWCASE, 'assets')).filter((p) => p.endsWith('.js')).map((p) => ({ p, text: readFileSync(p, 'utf8') }));
    expect(js.some(({ text }) => text.includes('showcase-marker'))).toBe(true);
    expect(js.some(({ text }) => text.includes('data-scroll-locked'))).toBe(true);
  });

  test('in the showcase build the initial chunks of / have neither the dialog library nor the showcase code', () => {
    const html = readFileSync(join(SHOWCASE, 'index.html'), 'utf8');
    const initial = [...html.matchAll(/(?:href|src)="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]!);
    expect(initial.length).toBeGreaterThan(2);
    for (const path of initial) {
      const text = readFileSync(join(SHOWCASE, path), 'utf8');
      expect(text, path).not.toContain('data-scroll-locked');
      expect(text, path).not.toContain('showcase-marker');
    }
    // and the showcase page's own HTML is the only place that names its route chunk
    expect(html).not.toContain('ui-showcase');
  });
});

// Task 9.4: the game is a lazy easter egg. It is its own chunk (never in the initial JS), and its e2e test hook exists in the
// showcase build only.
test.describe('the game (Task 9.4)', () => {
  // (D33: the placement sets are unused by the run, so their storage key is no longer in the chunk; the run's fallback fact stands in.)
  const MARKERS = ['portfolio:game-best', 'Nothing to see here, but nice find.', 'Wombat poop'];
  const assets = (dir: string) => walk(join(dir, 'assets')).filter((p) => p.endsWith('.js'));

  test('the game code and the fun facts are only in the lazy Game chunk; the initial chunks have none of it', () => {
    const game = assets(CLIENT).find((p) => /Game-[\w-]+\.js$/.test(p));
    expect(game, 'the lazy game chunk exists').toBeTruthy();
    const gameText = readFileSync(game!, 'utf8');
    for (const m of MARKERS) expect(gameText, `control: ${m} is in the game chunk`).toContain(m);
    const initial = [...html().matchAll(/(?:href|src)="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]!);
    for (const path of initial) {
      expect(path).not.toMatch(/Game-/);
      const text = readFileSync(join(CLIENT, path), 'utf8');
      for (const m of MARKERS) expect(text, `${path} must not contain ${m}`).not.toContain(m);
    }
    // the idle slime itself (button, pixel map as SVG) IS in the initial chunks: it is the entry point
    expect(initial.some((p) => /slimeIdle-/.test(p))).toBe(true);
  });

  test('the production build ships no test hook (control: the showcase build has it, in the game chunk only)', () => {
    const everything = walk(CLIENT)
      .filter((p) => /\.(html|css|js|data|json)$/.test(p))
      .map((p) => ({ p, text: readFileSync(p, 'utf8') }));
    const offenders = everything.filter(({ text }) => /__game\b|__GAME_TEST_HOOK__|finishNow/.test(text)).map(({ p }) => p.slice(CLIENT.length));
    expect(offenders).toEqual([]);
    const showcase = assets(SHOWCASE).filter((p) => /__game\b/.test(readFileSync(p, 'utf8')));
    expect(showcase.length, 'control: the showcase build has the hook').toBeGreaterThan(0);
    for (const p of showcase) expect(p).toMatch(/assets\/(testHook|Game)-[\w-]+\.js$/);
  });
});
