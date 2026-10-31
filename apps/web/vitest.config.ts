import { defineConfig } from 'vitest/config';

// Unit tests only; Playwright specs live in e2e/ and run through `pnpm e2e`.
export default defineConfig({
  define: { __GAME_TEST_HOOK__: false },
  test: {
    environment: 'node',
    include: ['app/**/*.test.ts', 'dev/**/*.test.ts', 'test-support/**/*.test.ts'],
  },
});
