import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { onPlatforms, SAVED, type OnOptions } from '../testLive';
import { REF, REPO, serviceKeyOf, SITE } from '../testPlatforms';
import { removeTempRoots } from '../testkit';
import { checkAction, statusAction } from './status';

afterEach(removeTempRoots);

/** Every kind of value a platform or this machine holds, each marked. */
const SECRET = {
  github: { SUPABASE_ACCESS_TOKEN: 'SENTINEL-gh-access', VERCEL_TOKEN: 'SENTINEL-gh-vercel' },
  vercel: { SUPABASE_SERVICE_ROLE_KEY: 'SENTINEL-vercel-service', SITE_URL: 'SENTINEL-vercel-site' },
  functions: { ANTHROPIC_API_KEY: 'SENTINEL-fn-provider', IP_HASH_SALT: 'SENTINEL-fn-salt' },
};
const MACHINE = { env: { ANTHROPIC_API_KEY: 'sk-SENTINEL-shell', VERCEL_TOKEN: 'SENTINEL-shell-vercel' } };

async function status(options: OnOptions = {}) {
  const result = await onPlatforms({ interactive: false, ...options });
  writeFileSync(join(result.ctx.root, '.env.local'), 'ANTHROPIC_EVAL_API_KEY=sk-SENTINEL-file\nIP_HASH_SALT=SENTINEL-file-salt\n');
  return result;
}

describe('status', () => {
  it('status never prints a secret value', async () => {
    const result = await status({ platform: SECRET, ...MACHINE });
    // as the real list does: a digest with each name
    await statusAction.run(result.ctx, {});
    expect(result.output()).not.toContain('SENTINEL');
    expect(result.output()).not.toContain(serviceKeyOf(REF));
    // while the names are there
    expect(result.output()).toMatch(/GitHub secrets[\s\S]*set: SUPABASE_ACCESS_TOKEN, VERCEL_TOKEN/);
    expect(result.output()).toMatch(/ANTHROPIC_EVAL_API_KEY/);
  });

  it('status never prints a secret value when every read fails with one in its error', async () => {
    const result = await status({ platform: SECRET, ...MACHINE });
    const quoting = async (): Promise<never> => {
      throw new Error(`refused sk-SENTINEL-shell SENTINEL-shell-vercel sk-SENTINEL-file ${serviceKeyOf(REF)}`);
    };
    result.ctx.github.listSecretNames = quoting;
    result.ctx.github.listVariableNames = quoting;
    result.ctx.vercel.envNames = quoting;
    result.ctx.supabase.listFunctionSecretNames = quoting;
    result.db.getActive = quoting;
    result.ctx.github.mainTipCi = quoting;
    await statusAction.run(result.ctx, {});
    expect(result.output()).not.toContain('SENTINEL');
    expect(result.output()).toMatch(/could not be read: refused \*\*\*/);
  });

  it('shows what this clone is set up against and which names are set or missing on each platform', async () => {
    const result = await status({ platform: SECRET });
    await statusAction.run(result.ctx, {});
    const output = result.output();
    for (const part of [REPO, `db (${REF})`, SITE]) expect(output).toContain(part);
    expect(output).toMatch(/GitHub secrets[^\n]*\n {2}set: SUPABASE_ACCESS_TOKEN, VERCEL_TOKEN\n {2}missing: SUPABASE_PROJECT_REF,/);
    expect(output).toMatch(/GitHub variables[^\n]*\n {2}set: none\n {2}missing: SITE_URL, SUPABASE_POOLER_HOST/);
    expect(output).toMatch(/Vercel variables[^\n]*\n {2}set: SUPABASE_SERVICE_ROLE_KEY, SITE_URL\n {2}missing: SUPABASE_URL/);
    expect(output).toMatch(/Chat function secrets[^\n]*\n {2}set: ANTHROPIC_API_KEY, IP_HASH_SALT\n {2}missing: ALLOWED_ORIGINS/);
    expect(result.fake.writes).toEqual([]);
  });

  it.each([
    ['full', /eval mode full/, /Last full eval: covers this clone's prompt/],
    ['stale', /eval mode full/, /Last full eval: older than this clone's prompt/],
    ['stale-partial', /eval mode partial, 2 case/, /Last full eval: older than/],
    ['skipped', /eval mode skipped/, /Last full eval: none on record/],
  ] as const)('says what is live and how it was evaluated (%s)', async (corpus, mode, full) => {
    const result = await status({ corpus });
    await statusAction.run(result.ctx, {});
    expect(result.output()).toMatch(/Active version [0-9a-f-]{36}/);
    expect(result.output()).toMatch(mode);
    expect(result.output()).toMatch(full);
    expect(result.output()).toMatch(/CI on main: success/);
  });

  it('says there is no live corpus', async () => {
    const result = await status({ corpus: 'none' });
    await statusAction.run(result.ctx, {});
    expect(result.output()).toMatch(/no active version/);
  });

  it('one platform that cannot be read does not hide the others', async () => {
    const result = await status({ platform: { ...SECRET, secretListFails: 'HTTP 403: forbidden' } });
    await statusAction.run(result.ctx, {});
    expect(result.output()).toMatch(/GitHub secrets[\s\S]*could not be read:[^\n]*forbidden/);
    expect(result.output()).toMatch(/Vercel variables[\s\S]*set: SUPABASE_SERVICE_ROLE_KEY/);
    expect(result.output()).toMatch(/Active version/);
  });

  it('with nothing set up yet it says so and calls nothing', async () => {
    const result = await status({ state: {} });
    await statusAction.run(result.ctx, {});
    expect(result.output()).toMatch(/GitHub repo: not set \(npm run portfolio -- github\)/);
    expect(result.output()).toMatch(/Supabase project: not set/);
    expect(result.fake.calls).toEqual([]);
  });
});

describe('check before push', () => {
  it('check before push lists untested reasons', async () => {
    const result = await onPlatforms({ interactive: false, corpus: 'stale-partial', platform: { ci: 'running' } });
    await checkAction.run(result.ctx, {});
    expect(result.output()).toContain('warning: the prompt, config or model changed since the last full eval');
    expect(result.output()).toContain('warning: only attack-one, trap-one were checked');
    expect(result.output()).toContain('warning: CI on main is running');
    // it only reads
    expect(result.fake.writes).toEqual([]);
  });

  it('says that a plain git push shows no warning, and that no hook is installed', async () => {
    const result = await onPlatforms({ interactive: false, corpus: 'skipped' });
    await checkAction.run(result.ctx, {});
    expect(result.output()).toContain('warning: evals were skipped for this corpus');
    expect(result.output()).toMatch(/plain git push shows no warning, and no git hook is installed/);
    expect(result.output()).toContain('npm run portfolio -- check');
    expect(result.output()).toMatch(/CI .*main as it is on GitHub/);
  });

  it('says when nothing untested was found', async () => {
    const result = await onPlatforms({ interactive: false });
    await checkAction.run(result.ctx, {});
    expect(result.output()).toMatch(/Nothing untested found/);
    // it is about main and this clone: what is live is whatever the last deploy shipped
    expect(result.output()).toMatch(/Nothing untested found in GitHub's main and this clone: .*not what is live/);
    expect(result.output()).not.toContain('warning:');
  });

  it('without a hosted project it says the corpus could not be checked rather than that all is well', async () => {
    const result = await onPlatforms({ interactive: false, state: { github: SAVED.github! } });
    await checkAction.run(result.ctx, {});
    expect(result.output()).toMatch(/warning: the live corpus could not be checked.*npm run portfolio -- supabase/);
    expect(result.output()).not.toMatch(/Nothing untested found/);
  });
});

describe('check before push without a GitHub repo on record', () => {
  it('says CI could not be checked, and never that it passed', async () => {
    const result = await onPlatforms({ interactive: false, state: { ...SAVED, github: undefined as never } });
    await checkAction.run(result.ctx, {});
    expect(result.output()).toContain('warning: CI on main could not be checked');
    expect(result.output()).not.toMatch(/Nothing untested found|CI on main passed/);
  });
});
