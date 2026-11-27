import { defineConfig } from 'vitest/config';
import { FIXTURE_MODEL_ALIAS } from '../../packages/shared/vitest.fixture-model.ts';

export default defineConfig({
  resolve: { alias: [FIXTURE_MODEL_ALIAS] },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
