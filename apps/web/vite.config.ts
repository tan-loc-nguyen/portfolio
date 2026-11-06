import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { assertFunctionsUrl, functionsBaseUrl } from './dev/functionsUrlGuard.ts';
import { assertLoopbackHost, functionsDevProxy, FUNCTIONS_DEV_PREFIX } from './dev/functionsDevProxy.ts';
import { contentWatch } from './dev/contentWatch.ts';
import { applyBuildEnv, readBuildEnvFile } from './dev/rootEnv.ts';

// Root .env.local via envDir; only VITE_* reaches the browser (D28).
const ROOT = resolve(import.meta.dirname, '../..');

// __GAME_TEST_HOOK__: true only in the showcase build (UI_SHOWCASE=1), else compile-time false
export default defineConfig(({ command, isPreview }) => {
  // loader names only (dev/rootEnv.ts)
  applyBuildEnv(readBuildEnvFile(ROOT), process.env);
  if (command === 'build') assertFunctionsUrl(process.env, process.env['SUPABASE_URL']);

  // dev only: preview shares `command`, so it is excluded explicitly
  const isDev = command === 'serve' && !isPreview;
  const proxy = isDev ? functionsDevProxy(process.env['SUPABASE_URL']) : undefined;

  return {
    envDir: ROOT,
    define: {
      __GAME_TEST_HOOK__: JSON.stringify(process.env['UI_SHOWCASE'] === '1'),
      // only this derived URL reaches the client, never SUPABASE_URL itself or any key
      __FUNCTIONS_URL__: JSON.stringify(proxy ? FUNCTIONS_DEV_PREFIX.slice(0, -1) : (functionsBaseUrl(process.env['SUPABASE_URL']) ?? '')),
    },
    // `~/` = app/ (tsconfig paths): the alias the shadcn CLI (components.json) writes imports with.
    resolve: { tsconfigPaths: true },
    plugins: [
      tailwindcss(),
      reactRouter(),
      contentWatch(ROOT),
      {
        // sees CLI flags, so `--host` is visible
        name: 'functions-dev-proxy-host-guard',
        config: (userConfig) => {
          if (proxy) assertLoopbackHost(userConfig.server?.host);
        },
      },
    ],
    server: { ...(proxy && { proxy }) },
    // preview would inherit server.proxy
    preview: { proxy: {} },
  };
});
