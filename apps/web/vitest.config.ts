import { defineConfig } from 'vitest/config';

// Unit tests only; Playwright specs live in e2e/ and run through `pnpm e2e`.
export default defineConfig({
  // Hermetic: no .env file is read by the unit tests (the root .env.local is the owner's real one); specs stub what they need.
  envDir: false,
  define: { __GAME_TEST_HOOK__: false, __FUNCTIONS_URL__: JSON.stringify('') },
  test: {
    environment: 'node',
    include: ['app/**/*.test.ts', 'dev/**/*.test.ts', 'test-support/**/*.test.ts'],
  },
});
