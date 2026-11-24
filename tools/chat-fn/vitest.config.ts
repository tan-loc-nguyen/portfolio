import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The Edge Function is Deno code that imports bare specifiers from supabase/functions/chat/deno.json. Mirror that import
// map here so the same files run under Vitest (Node) without changes. The npm packages are resolved from this package's
// node_modules (the function folder has none), pinned to the same versions as deno.json.
const chatEntry = fileURLToPath(new URL('../../packages/shared/src/chat/index.ts', import.meta.url));
const require = createRequire(import.meta.url);

export default defineConfig({
  root: fileURLToPath(new URL('../../supabase/functions/chat', import.meta.url)),
  // Keep Vite's cache in this package: no node_modules folder inside supabase/functions/chat.
  cacheDir: fileURLToPath(new URL('./node_modules/.vite', import.meta.url)),
  resolve: {
    alias: {
      '@portfolio/shared/chat': chatEntry,
      '@ai-sdk/anthropic': require.resolve('@ai-sdk/anthropic'),
      '@ai-sdk/openai': require.resolve('@ai-sdk/openai'),
      '@supabase/supabase-js': require.resolve('@supabase/supabase-js'),
    },
  },
  test: {
    environment: 'node',
    include: ['**/*.test.ts'],
  },
});
