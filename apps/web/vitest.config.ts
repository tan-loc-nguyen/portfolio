import { defineConfig } from 'vitest/config';

// Unit tests only; Playwright specs live in e2e/ and run through `pnpm e2e`.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['app/**/*.test.ts', 'test-support/**/*.test.ts'],
  },
});
