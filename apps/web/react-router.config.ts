import type { Config } from '@react-router/dev/config';

// D22: static, prerendered page. `ssr: false` = no runtime server; `prerender: ['/']` renders the single page to
// build/client/index.html at build time (build-time loaders, Task 7.2, run during this step).
//
// UI_SHOWCASE=1 (e2e only, see playwright.config.ts) additionally prerenders the /__ui test route (app/routes.ts) and
// writes to build-showcase/, so the production output in build/ can never contain it.
const showcase = process.env['UI_SHOWCASE'] === '1';

export default {
  ssr: false,
  prerender: showcase ? ['/', '/__ui'] : ['/'],
  ...(showcase ? { buildDirectory: 'build-showcase' } : {}),
} satisfies Config;
