import { defineConfig, devices } from '@playwright/test';

// The e2e suite runs against BUILT output served by `vite preview`, the thing that ships, so the
// inline-script-before-first-paint behaviour is tested for real. Not part of `pnpm test`.
//  - 4173: the production build (build/client): everything except ui.spec.ts.
//  - 4174: the showcase build (build-showcase/client, UI_SHOWCASE=1): the same site plus the /__ui test route that
//    ui.spec.ts needs, and (Task 9.4) the game's `window.__game` test hook that game.spec.ts needs. It is a separate build
//    directory so the production output can never contain either.
const PORT = 4173;
const SHOWCASE_PORT = 4174;
const DEV_PORT = 4175;

// The fictional corpus (D29): e2e never reads a database and must not depend on one.
// The ambient variables that change the output are cleared, so the result does not depend on the machine: the web app
// also reads the repo-root .env.local, and a value set here (even an empty one) always wins over it
// (og:url comes from SITE_URL / Vercel's host; CI and VERCEL are cleared because they refuse CORPUS_SOURCE=example).
const buildEnv = {
  CORPUS_SOURCE: 'example',
  CORPUS_REQUIRE_ACTIVE: '',
  CORPUS_READER_DATABASE_URL: '',
  LOCAL_API_URL: '',
  SITE_URL: '',
  CI: '',
  VERCEL: '',
  VERCEL_URL: '',
  VERCEL_PROJECT_PRODUCTION_URL: '',
  // Task 8.2: a fake functions base on the page's own origin (the chat client calls `${base}/chat?forceFunctionRegion=fake`);
  // chat.spec.ts answers it with `page.route`. Wiring it at build time is what shows the ask section and the chat entry
  // points (without it the page offers the contact card only).
  VITE_FUNCTIONS_URL: `http://127.0.0.1:${PORT}/__fake-functions`,
  VITE_FUNCTIONS_REGION: 'fake',
};

// Task 8.2 fix round: the `react-router dev` server (React StrictMode ON: mount, cleanup, mount) with the same fake chat
// endpoint, for chat-dev.spec.ts only. StrictMode double effects do not happen in a production build, so the built-output
// project cannot see bugs of that kind.
const devEnv = { ...buildEnv, VITE_FUNCTIONS_URL: `http://127.0.0.1:${DEV_PORT}/__fake-functions` };

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', testIgnore: /(ui|game|chat-dev)\.spec\.ts/, use: { ...devices['Desktop Chrome'], baseURL: `http://127.0.0.1:${PORT}` } },
    { name: 'showcase', testMatch: /(ui|game)\.spec\.ts/, use: { ...devices['Desktop Chrome'], baseURL: `http://127.0.0.1:${SHOWCASE_PORT}` } },
    { name: 'dev', testMatch: /chat-dev\.spec\.ts/, use: { ...devices['Desktop Chrome'], baseURL: `http://127.0.0.1:${DEV_PORT}` } },
  ],
  webServer: [
    {
      command: `pnpm build && pnpm preview --host 127.0.0.1 --port ${PORT} --strictPort`,
      env: buildEnv,
      url: `http://127.0.0.1:${PORT}`,
      timeout: 180_000,
      reuseExistingServer: false,
    },
    {
      // Waits for the production build to finish (its server answers only after `pnpm build`): two builds at once
      // would share .react-router/ and the Vite cache.
      command: `node scripts/wait-for.ts http://127.0.0.1:${PORT} && UI_SHOWCASE=1 pnpm build && UI_SHOWCASE=1 pnpm preview --host 127.0.0.1 --port ${SHOWCASE_PORT} --strictPort`,
      env: buildEnv,
      url: `http://127.0.0.1:${SHOWCASE_PORT}`,
      timeout: 300_000,
      reuseExistingServer: false,
    },
    {
      // After the showcase server is up (both builds are done: dev and build share .react-router/ and the Vite cache).
      command: `node scripts/wait-for.ts http://127.0.0.1:${SHOWCASE_PORT} && pnpm dev --host 127.0.0.1 --port ${DEV_PORT} --strictPort`,
      env: devEnv,
      url: `http://127.0.0.1:${DEV_PORT}`,
      timeout: 360_000,
      reuseExistingServer: false,
    },
  ],
});
