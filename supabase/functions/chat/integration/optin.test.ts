// The integration suite is opt-in: it resets the local database, so plain `pnpm test` must never run it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import unit from '../../../../tools/chat-fn/vitest.config.ts';
import integration from '../../../../tools/chat-fn/vitest.integration.config.ts';

describe('integration opt-in', () => {
  it('chat-fn integration suite still skips without the opt-in', () => {
    expect(unit.test?.env).toBeUndefined();
    expect(process.env['SUPABASE_INTEGRATION']).toBeUndefined();
    const suite = readFileSync(new URL('./integration.test.ts', import.meta.url), 'utf8');
    expect(suite).toMatch(/^describe\.runIf\(process\.env\['SUPABASE_INTEGRATION'\]\)\(/m);
  });

  it('the integration config opts in, for that one file, with its long timeouts', () => {
    expect(integration.test).toMatchObject({
      env: { SUPABASE_INTEGRATION: '1' },
      include: ['integration/integration.test.ts'],
      testTimeout: 90_000,
      hookTimeout: 1_500_000,
    });
    expect(integration.root).toBe(unit.root);
    expect(integration.resolve).toBe(unit.resolve);
  });

  it('pnpm test:integration opts in through that config, not through the shell', () => {
    const { scripts } = JSON.parse(readFileSync(new URL('../../../../tools/chat-fn/package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> };
    expect(scripts['test:integration']).toBe('vitest run --config vitest.integration.config.ts');
  });
});
