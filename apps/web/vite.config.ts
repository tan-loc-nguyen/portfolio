import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import { functionsDevProxy, FUNCTIONS_DEV_PREFIX } from './dev/functionsDevProxy.ts';
import { applyBuildEnv, BUILD_ENV_PREFIXES } from './dev/rootEnv.ts';

// One env file for the whole repo: the ROOT `.env.local` (template: `.env.example`). Vite reads it through `envDir` and
// only VITE_-prefixed names reach the browser (D28); no secret may carry that prefix.
const ROOT = resolve(import.meta.dirname, '../..');

// __GAME_TEST_HOOK__ (Task 9.4): true only in the e2e showcase build (UI_SHOWCASE=1, its own build directory); in every other
// build it is a compile-time false, so the game's `window.__game` test hook is dead code that is never bundled.
export default defineConfig(({ command, mode, isPreview }) => {
  // The build-time loader reads process.env: copy its few names (explicit list, process env wins) from the root file.
  // The rest of the root file is never loaded into this process (dev/rootEnv.ts).
  applyBuildEnv(loadEnv(mode, ROOT, BUILD_ENV_PREFIXES), process.env);

  // Dev-only: LOCAL_API_URL (not VITE_-prefixed, so it never reaches the bundle) proxies /functions/v1/ to the local Supabase
  // API (dev/functionsDevProxy.ts) and makes the client's functions base the same-origin prefix. `vite build` has no dev
  // server, and `vite preview` (same `command`) is excluded explicitly, so neither the variable nor the header can reach a build.
  const isDev = command === 'serve' && !isPreview;
  const localApiUrl = isDev ? loadEnv(mode, ROOT, ['LOCAL_API_'])['LOCAL_API_URL'] : undefined;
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
    plugins: [tailwindcss(), reactRouter()],
    server: { ...(proxy && { proxy }) },
    // `vite preview` would inherit server.proxy, so it is emptied explicitly.
    preview: { proxy: {} },
  };
});
