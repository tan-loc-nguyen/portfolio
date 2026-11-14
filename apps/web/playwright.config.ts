import { defineConfig, devices } from '@playwright/test';

// e2e runs against BUILT output (`vite preview`) so first-paint script behaviour is real; not part of `pnpm test`.
//  - 4173: production build, everything except ui.spec.ts
//  - 4174: showcase build (UI_SHOWCASE=1, own directory): adds the /__ui route and the game test hook
const PORT = 4173;
const SHOWCASE_PORT = 4174;
const DEV_PORT = 4175;

// Fictional corpus (D29): e2e never touches a database. Ambient output-changing vars are cleared (a value set here,
// even empty, wins over .env.local); CI and VERCEL refuse CORPUS_SOURCE=example.
const buildEnv = {
  CORPUS_SOURCE: 'example',
  CORPUS_REQUIRE_ACTIVE: '',
  SUPABASE_SERVICE_ROLE_KEY: '',
  SITE_URL: '',
  CI: '',
  VERCEL: '',
  VERCEL_URL: '',
  VERCEL_PROJECT_PRODUCTION_URL: '',
  // fake API origin (it has a path, so no dev proxy starts); the chat calls <it>/functions/v1/chat, answered by `page.route`
  SUPABASE_URL: `http://127.0.0.1:${PORT}/__fake-supabase`,
};

// dev server (StrictMode) for chat-dev.spec.ts: built output cannot show double-effect bugs
const devEnv = { ...buildEnv, SUPABASE_URL: `http://127.0.0.1:${DEV_PORT}/__fake-supabase` };

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  // Same layout everywhere: macOS draws overlay scrollbars (0 px), Linux CI draws 15 px ones, which shifted every width.
  use: { trace: 'retain-on-failure', launchOptions: { args: ['--hide-scrollbars'] } },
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
      // waits for the production build: two builds at once would share .react-router/ and the Vite cache
      command: `node scripts/wait-for.ts http://127.0.0.1:${PORT} && UI_SHOWCASE=1 pnpm build && UI_SHOWCASE=1 pnpm preview --host 127.0.0.1 --port ${SHOWCASE_PORT} --strictPort`,
      env: buildEnv,
      url: `http://127.0.0.1:${SHOWCASE_PORT}`,
      timeout: 300_000,
      reuseExistingServer: false,
    },
    {
      // after the showcase server is up (dev and build share .react-router/ and the Vite cache)
      command: `node scripts/wait-for.ts http://127.0.0.1:${SHOWCASE_PORT} && pnpm dev --host 127.0.0.1 --port ${DEV_PORT} --strictPort`,
      env: devEnv,
      url: `http://127.0.0.1:${DEV_PORT}`,
      timeout: 360_000,
      reuseExistingServer: false,
    },
  ],
});
