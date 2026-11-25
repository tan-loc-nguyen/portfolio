import { createGithub } from '@portfolio/platform-tools/github';
import { createSupabase } from '@portfolio/platform-tools/supabase';
import { createVercel } from '@portfolio/platform-tools/vercel';
import { describe, expect, it } from 'vitest';
import { syncSiteOrigin } from './origin';
import { IncompleteError, UsageError } from './step';
import { platforms, PROJECT, REF, REPO, type PlatformOptions } from './testPlatforms';

const TOKEN = 'sbp_SENTINELaccess';

function setUp(options: PlatformOptions = {}) {
  const fake = platforms({ environment: true, ...options });
  const deps = {
    github: createGithub(fake.run),
    vercel: createVercel({ run: fake.run }),
    supabase: createSupabase({ run: fake.run, fetch: fake.fetch, accessToken: TOKEN }),
    repo: REPO,
    project: PROJECT,
    ref: REF,
  };
  return { fake, deps };
}

describe('syncSiteOrigin', () => {
  it('writes the GitHub variable, the Vercel variable and ALLOWED_ORIGINS in one action', async () => {
    const { fake, deps } = setUp();
    await syncSiteOrigin('https://www.example.com', deps);
    expect(fake.writes).toEqual(['github variable SITE_URL', 'vercel SITE_URL', 'function ALLOWED_ORIGINS']);
    expect(fake.state.variables.get('SITE_URL')).toBe('https://www.example.com');
    // the build and `vercel pull` have to read it back
    expect(fake.state.vercel.get('SITE_URL')).toEqual({ value: 'https://www.example.com', sensitive: false });
    expect(fake.calls.find((c) => c.args[0] === 'env')?.args).toContain('--no-sensitive');
    expect(fake.functionsOf(REF).get('ALLOWED_ORIGINS')).toBe('https://www.example.com');
  });

  // the live chat would answer only this machine, and every visitor would be refused
  it.each([
    'https://localhost', 'https://localhost:5173', 'https://localhost.', 'https://app.localhost', 'https://127.0.0.1', 'https://127.0.0.1:8443', 'https://127.10.20.30',
    'https://[::1]', 'https://[::1]:3000', 'https://[::ffff:7f00:1]', 'https://0.0.0.0',
  ])('rejects the loopback address %s before any call', async (url) => {
    const { fake, deps } = setUp();
    await expect(syncSiteOrigin(url, deps)).rejects.toThrow(/this machine/);
    expect(fake.calls).toEqual([]);
  });

  it.each(['https://localhost.example.com', 'https://127.example.com', 'https://notlocalhost'])('accepts the public name %s', async (url) => {
    const { fake, deps } = setUp();
    await syncSiteOrigin(url, deps);
    expect(fake.writes).toHaveLength(3);
  });

  // gh follows a rename or transfer, so the old name would write to a repo nobody was shown
  it('stops when the saved repo now leads to another one, before writing anything', async () => {
    const { fake, deps } = setUp({ renamedTo: 'someone/else' });
    await expect(syncSiteOrigin('https://example.com', deps)).rejects.toThrow(/me\/site now leads to someone\/else.*npm run portfolio -- github/s);
    expect(fake.writes).toEqual([]);
  });

  it('takes the same repo in other capitals', async () => {
    const { fake, deps } = setUp({ renamedTo: 'Me/Site' });
    await syncSiteOrigin('https://example.com', deps);
    expect(fake.writes).toHaveLength(3);
  });

  it('origin sync rejects a trailing slash', async () => {
    const { fake, deps } = setUp();
    await expect(syncSiteOrigin('https://example.com/', deps)).rejects.toThrow(UsageError);
    await expect(syncSiteOrigin('https://example.com/', deps)).rejects.toThrow(/no path and no trailing slash/);
    expect(fake.calls).toEqual([]);
    expect(fake.api.requests).toEqual([]);
  });

  it.each([
    'http://example.com', 'example.com', 'https://example.com/app', 'https://example.com?x=1', 'https://example.com#x', 'https://*.example.com',
    'https://Example.com', 'https://example.com:443', ' https://example.com', 'https://a.example,https://b.example', 'https://user:SENTINELpw@example.com', '',
  ])('rejects %j before any call, without repeating it', async (url) => {
    const { fake, deps } = setUp();
    const error = await syncSiteOrigin(url, deps).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(UsageError);
    expect((error as Error).message).not.toContain('SENTINEL');
    expect(fake.calls).toEqual([]);
  });

  it.each([
    ['github variable SITE_URL', [], ['the GitHub variable SITE_URL', 'the Vercel variable SITE_URL', 'the function secret ALLOWED_ORIGINS']],
    ['vercel SITE_URL', ['the GitHub variable SITE_URL'], ['the Vercel variable SITE_URL', 'the function secret ALLOWED_ORIGINS']],
    ['function ALLOWED_ORIGINS', ['the GitHub variable SITE_URL', 'the Vercel variable SITE_URL'], ['the function secret ALLOWED_ORIGINS']],
  ])('a failure at %s says what was written, and running it again writes all three', async (failing, written, left) => {
    const { fake, deps } = setUp();
    fake.failOnce(failing);
    const error = await syncSiteOrigin('https://example.com', deps).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(IncompleteError);
    expect((error as Error).message).toContain(`Written: ${written.join(', ') || 'none'}.`);
    expect((error as Error).message).toContain(`Not written: ${left.join(', ')}.`);
    expect((error as Error).message).toMatch(/safe to run again/i);
    await syncSiteOrigin('https://example.com', deps);
    expect(fake.writes.slice(-3)).toEqual(['github variable SITE_URL', 'vercel SITE_URL', 'function ALLOWED_ORIGINS']);
  });

  it('with no Vercel CLI it stops before writing anything', async () => {
    const { fake, deps } = setUp({ vercelInstalled: false });
    await expect(syncSiteOrigin('https://example.com', deps)).rejects.toThrow(/vercel is not installed/);
    expect(fake.writes).toEqual([]);
  });

  it('with a refused access token it stops before writing anything', async () => {
    const { fake, deps } = setUp();
    fake.api.token = 'another';
    await expect(syncSiteOrigin('https://example.com', deps)).rejects.toThrow(/HTTP 401/);
    expect(fake.writes).toEqual([]);
  });
});
