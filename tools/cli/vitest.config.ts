import { defineConfig } from 'vitest/config';
import { FIXTURE_MODEL_ALIAS } from '../../packages/shared/vitest.fixture-model.ts';

export default defineConfig({
  resolve: { alias: [FIXTURE_MODEL_ALIAS] },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // the tests that run real git take over 5 s on Windows runners
    ...(process.platform === 'win32' && { testTimeout: 30_000, hookTimeout: 30_000 }),
  },
});
