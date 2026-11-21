// Spec 7.5: a release goes to the database the user picked, never to whatever .env.local points at.
import { describe, expect, it, vi } from 'vitest';
import type { State } from '@portfolio/platform-tools/state';
import { resolveTarget } from './target';

const state: State = { supabase: { ref: 'abcref', name: 'old-name', orgId: 'o' }, steps: {} };
const supabase = (over: Partial<Parameters<typeof resolveTarget>[1]['supabase']> = {}) => ({
  localStatus: vi.fn(async () => ({ url: 'http://127.0.0.1:54321', serviceRoleKey: 'local-key' })),
  listProjects: vi.fn(async () => [{ ref: 'abcref', name: 'my site', orgId: 'o', region: 'r' }]),
  apiKeys: vi.fn(async (ref: string) => ({ url: `https://${ref}.supabase.co`, serviceRoleKey: 'hosted-key' })),
  ...over,
});

describe('resolveTarget', () => {
  it('local uses the running stack', async () => {
    const s = supabase();
    expect(await resolveTarget('local', { state, supabase: s })).toEqual({ kind: 'local', label: 'Target: LOCAL (http://127.0.0.1:54321)', url: 'http://127.0.0.1:54321', serviceRoleKey: 'local-key' });
    expect(s.listProjects).not.toHaveBeenCalled();
    expect(s.apiKeys).not.toHaveBeenCalled();
  });

  it('local refuses when the stack is not running', async () => {
    await expect(resolveTarget('local', { state, supabase: supabase({ localStatus: async () => null }) })).rejects.toThrow(/pnpm db:start/);
  });

  it('prod target refused without state', async () => {
    const s = supabase();
    await expect(resolveTarget('prod', { state: { steps: {} }, supabase: s })).rejects.toThrow(/no Supabase project picked.*pnpm portfolio supabase/);
    expect(s.apiKeys).not.toHaveBeenCalled();
  });

  it('prod target refused when the ref is not in the logged-in account', async () => {
    const s = supabase({ listProjects: vi.fn(async () => [{ ref: 'other', name: 'x', orgId: 'o', region: 'r' }]) });
    await expect(resolveTarget('prod', { state, supabase: s })).rejects.toThrow(/abcref is not in the Supabase account/);
    expect(s.apiKeys).not.toHaveBeenCalled();
  });

  it('prod takes the name from the account and the key from the CLI, never from the environment', async () => {
    const s = supabase();
    vi.stubEnv('SUPABASE_URL', 'https://other.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'env-key');
    expect(await resolveTarget('prod', { state, supabase: s })).toEqual({ kind: 'prod', label: 'Target: hosted project my site (abcref)', url: 'https://abcref.supabase.co', serviceRoleKey: 'hosted-key' });
    vi.unstubAllEnvs();
  });
});
