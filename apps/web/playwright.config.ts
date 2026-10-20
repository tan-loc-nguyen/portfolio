import { defineConfig, devices } from '@playwright/test';

// The e2e suite runs against the PRODUCTION output (prerendered build/client served by `vite preview`), the thing
// that ships, so the inline-script-before-first-paint behaviour is tested for real. Not part of `pnpm test`.
const PORT = 4173;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `pnpm build && pnpm preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    // The fictional corpus (D29): e2e never reads a database and must not depend on one.
    // The ambient variables that change the output are cleared, so the result does not depend on the machine
    // (og:url comes from SITE_URL / Vercel's host; CI/VERCEL would only matter for a database source).
    env: {
      CORPUS_SOURCE: 'fixtures',
      CORPUS_REQUIRE_ACTIVE: '',
      SITE_URL: '',
      VERCEL: '',
      VERCEL_URL: '',
      VERCEL_PROJECT_PRODUCTION_URL: '',
    },
    url: `http://127.0.0.1:${PORT}`,
    timeout: 180_000,
    reuseExistingServer: false,
  },
});
