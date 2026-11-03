import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import { assertFunctionsUrl } from './dev/functionsUrlGuard.ts';
import { assertLoopbackHost, functionsDevProxy, FUNCTIONS_DEV_PREFIX } from './dev/functionsDevProxy.ts';
import { contentWatch } from './dev/contentWatch.ts';
import { applyBuildEnv, readBuildEnvFile } from './dev/rootEnv.ts';

// Root .env.local via envDir; only VITE_* reaches the browser (D28).
const ROOT = resolve(import.meta.dirname, '../..');

// __GAME_TEST_HOOK__ (Task 9.4): true only in the e2e showcase build (UI_SHOWCASE=1, its own build directory); in every other
// build it is a compile-time false, so the game's `window.__game` test hook is dead code that is never bundled.
export default defineConfig(({ command, isPreview, mode }) => {
  // loader names only (dev/rootEnv.ts)
  const rootFile = readBuildEnvFile(ROOT);
  applyBuildEnv(rootFile, process.env);
  if (command === 'build') assertFunctionsUrl(process.env, loadEnv(mode, ROOT, 'VITE_FUNCTIONS_URL')['VITE_FUNCTIONS_URL']);

  // dev only: preview shares `command`, so it is excluded explicitly
  const isDev = command === 'serve' && !isPreview;
  const localApiUrl = isDev ? (process.env['LOCAL_API_URL'] ?? rootFile['LOCAL_API_URL']) : undefined;
  const proxy = functionsDevProxy(localApiUrl);

  return {
    envDir: ROOT,
    define: {
      __GAME_TEST_HOOK__: JSON.stringify(process.env['UI_SHOWCASE'] === '1'),
      ...(proxy && {
        'import.meta.env.VITE_FUNCTIONS_URL': JSON.stringify(FUNCTIONS_DEV_PREFIX.slice(0, -1)),
        'import.meta.env.VITE_FUNCTIONS_REGION': JSON.stringify(''),
      }),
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
