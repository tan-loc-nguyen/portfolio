import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // the tests that run real git take over 5 s on Windows runners
    ...(process.platform === 'win32' && { testTimeout: 30_000, hookTimeout: 30_000 }),
  },
});
