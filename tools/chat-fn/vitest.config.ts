import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The Edge Function is Deno code that imports bare specifiers from supabase/functions/chat/deno.json. Mirror that import
// map here so the same files run under Vitest (Node) without changes.
const chatEntry = fileURLToPath(new URL('../../packages/shared/src/chat/index.ts', import.meta.url));

export default defineConfig({
  root: fileURLToPath(new URL('../../supabase/functions/chat', import.meta.url)),
  // Keep Vite's cache in this package: no node_modules folder inside supabase/functions/chat.
  cacheDir: fileURLToPath(new URL('./node_modules/.vite', import.meta.url)),
  resolve: { alias: { '@portfolio/shared/chat': chatEntry } },
  test: {
    environment: 'node',
    include: ['**/*.test.ts'],
  },
});
