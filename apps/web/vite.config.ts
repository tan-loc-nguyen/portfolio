import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { chatDevProxy } from './dev/chatDevProxy.ts';

const proxy = chatDevProxy(process.env['CHAT_DEV_PROXY_TARGET']);

// Only VITE_-prefixed variables reach the bundle (Vite default); no secret may carry that prefix (D28).
// __GAME_TEST_HOOK__ (Task 9.4): true only in the e2e showcase build (UI_SHOWCASE=1, its own build directory); in every other
// build it is a compile-time false, so the game's `window.__game` test hook is dead code that is never bundled.
export default defineConfig({
  define: { __GAME_TEST_HOOK__: JSON.stringify(process.env['UI_SHOWCASE'] === '1') },
  // `~/` = app/ (tsconfig paths): the alias the shadcn CLI (components.json) writes imports with.
  resolve: { tsconfigPaths: true },
  plugins: [tailwindcss(), reactRouter()],
  // Dev-only chat proxy (dev/chatDevProxy.ts, README "Local real-AI run"): active only when CHAT_DEV_PROXY_TARGET is set.
  // `vite preview` would inherit server.proxy, so it is emptied explicitly; builds have no dev server at all.
  server: { ...(proxy && { proxy }) },
  preview: { proxy: {} },
});
