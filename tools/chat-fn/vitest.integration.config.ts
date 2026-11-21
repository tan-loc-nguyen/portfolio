import { defineConfig } from 'vitest/config';
import base from './vitest.config.ts';

// `pnpm test:integration`: the opt-in is set here because an inline VAR=1 in a script does not run on Windows.
export default defineConfig({
  ...base,
  test: { ...base.test, include: ['integration/integration.test.ts'], env: { SUPABASE_INTEGRATION: '1' }, testTimeout: 90_000, hookTimeout: 1_500_000 },
});
