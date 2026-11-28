import { readState, writeState } from '@portfolio/platform-tools/state';
import { afterEach, describe, expect, it } from 'vitest';
import { IncompleteError, MissingFlagError, UsageError } from '../step';
import { onPlatforms, outputAtQuestion, SAVED, type OnOptions } from '../testLive';
import { PROJECT, REF, REPO, SITE, type PlatformOptions } from '../testPlatforms';
import { removeTempRoots } from '../testkit';
import { deployStep } from './deploy';
import { counterpart, domainAction } from './domain';

afterEach(removeTempRoots);

const TOKEN = 'sbp_SENTINELaccess';
const DOMAIN = 'www.example.com';
const URL_ = `https://${DOMAIN}`;
const REDIRECT = `vercel redirect example.com -> ${DOMAIN} (308)`;
const ORIGIN_WRITES = ['github variable SITE_URL', 'vercel SITE_URL', 'function ALLOWED_ORIGINS'];
const SWITCH = /Switch your site to/;
const ADD = /Add www\.example\.com to the Vercel project/;

const SET_UP = { ...SAVED, secrets: { setFor: { repo: REPO, ref: REF, projectId: PROJECT.projectId, siteUrl: SITE } } };

async function domain(options: OnOptions = {}) {
  const result = await onPlatforms({ interactive: false, env: { SUPABASE_ACCESS_TOKEN: TOKEN }, state: SET_UP, ...options });
  result.fake.api.token = TOKEN;
  return result;
}
type Result = Awaited<ReturnType<typeof domain>>;
const CUSTOM = { domain: DOMAIN, yes: true };
const run = (result: Result, flags: Record<string, string | boolean> = CUSTOM) => domainAction.run(result.ctx, flags).then(() => undefined, (e: unknown) => e as Error);
const adds = (result: Result) => result.fake.writes.filter((write) => write.startsWith('vercel domain add'));
const switched = (result: Result) => result.fake.writes.some((write) => ORIGIN_WRITES.includes(write) || write === 'dispatch deploy.yml');
function noTokenShown(result: Result, error?: Error) {
  expect(`${result.output()}\n${error?.message ?? ''}\n${JSON.stringify(result.asked)}\n${JSON.stringify(result.fake.calls.map((c) => c.args))}`).not.toContain('SENTINEL');
}

describe('custom domain', () => {
  it('domain flow syncs origin only after verify succeeds', async () => {
    const atSleep: string[][] = [];
    const result = await domain({ platform: { dnsLooks: 3 } });
    result.ctx.sleep = async () => void atSleep.push([...result.fake.writes]);
    expect(await run(result)).toBeUndefined();
    // three failed looks, and nothing but the domain was added while they failed
    expect(atSleep.length).toBeGreaterThanOrEqual(3);
    for (const writes of atSleep.slice(0, 3)) expect(writes).toEqual([`vercel domain add ${DOMAIN}`, REDIRECT]);
    expect(result.fake.writes).toEqual([`vercel domain add ${DOMAIN}`, REDIRECT, ...ORIGIN_WRITES, 'dispatch deploy.yml']);
    expect(result.fake.state.variables.get('SITE_URL')).toBe(URL_);
    expect(result.fake.functionsOf(REF).get('ALLOWED_ORIGINS')).toBe(URL_);
    expect(result.output()).toContain(`Live: ${URL_}`);
    noTokenShown(result);
  });

  it('shows the DNS records, and gives up after the wait with nothing switched', async () => {
    const waited: number[] = [];
    const result = await domain({ platform: { dnsLooks: 1000 }, sleep: async (ms) => void waited.push(ms) });
    const error = await run(result, { ...CUSTOM, wait: '2' });
    expect(result.output()).toContain('76.76.21.21');
    expect(waited.reduce((sum, ms) => sum + ms, 0)).toBe(2 * 60_000);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(/not verified yet.*still uses https:\/\/site\.vercel\.app.*npm run portfolio -- domain --domain www\.example\.com/s);
    expect(switched(result)).toBe(false);
    expect(readState(result.ctx.root).siteUrl).toBe(SITE);
  });

  it('--wait 0 looks once and does not wait', async () => {
    let slept = 0;
    const result = await domain({ platform: { dnsLooks: 1000 }, sleep: async () => void slept++ });
    expect(await run(result, { ...CUSTOM, wait: '0' })).toBeInstanceOf(IncompleteError);
    expect(slept).toBe(0);
  });

  it('run again it carries on, and adds nothing twice', async () => {
    const result = await domain({ platform: { dnsLooks: 1 } });
    await run(result, { ...CUSTOM, wait: '0' });
    expect(await run(result)).toBeUndefined();
    expect(adds(result)).toHaveLength(1);
    expect(result.output()).toMatch(/already on the project/);
  });

  it('a look that fails while waiting does not end the wait', async () => {
    const result = await domain({ platform: { dnsLooks: 1 } });
    const verify = result.ctx.vercel.domainsVerify;
    let looks = 0;
    result.ctx.vercel.domainsVerify = async (...args) => {
      if (++looks === 2) throw new Error('network down');
      return verify(...args);
    };
    expect(await run(result)).toBeUndefined();
    expect(switched(result)).toBe(true);
  });

  it('says first that an old project has to release the domain', async () => {
    const result = await domain({ interactive: true, answers: [TOKEN, false] });
    // the token is pasted at a terminal
    result.ctx.env = {};
    const atQuestion = outputAtQuestion(result, ADD);
    const error = await run(result, { domain: DOMAIN });
    expect(atQuestion()).toMatch(/another project.*remove it there first.*never moves a domain/is);
    expect(result.asked.at(-1)?.initial).toBe(false);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(result.fake.writes).toEqual([]);
  });

  it('a domain another project holds is not forced across', async () => {
    const result = await domain({ platform: { domainTaken: true } });
    const error = await run(result);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(/already assigned to another project.*remove it there first/s);
    expect(result.fake.calls.filter((c) => c.args[0] === 'domains').flatMap((c) => c.args)).not.toContain('--force');
    expect(switched(result)).toBe(false);
  });

  it('shows what is untested and asks before it switches, with No as the default', async () => {
    const result = await domain({ interactive: true, corpus: 'skipped', answers: [TOKEN, true, true, false] });
    const atQuestion = outputAtQuestion(result, SWITCH);
    const error = await run(result, { domain: DOMAIN });
    expect(atQuestion()).toContain('warning: evals were skipped for this corpus');
    expect(result.asked.map((a) => [a.kind, a.initial])).toEqual([['password', undefined], ['confirm', false], ['confirm', false], ['confirm', false]]);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(switched(result)).toBe(false);
    expect(readState(result.ctx.root).siteUrl).toBe(SITE);
  });

  it('afterwards the secrets step still counts as done for the new address', async () => {
    const result = await domain();
    await run(result);
    expect(readState(result.ctx.root).siteUrl).toBe(URL_);
    expect(readState(result.ctx.root).secrets?.setFor?.siteUrl).toBe(URL_);
  });

  it('a deploy that fails after the switch says the address is already switched', async () => {
    const result = await domain({ platform: { deploy: { fails: true } } });
    const error = await run(result);
    expect(error?.message).toMatch(/FAILED.*already switched to https:\/\/www\.example\.com.*npm run portfolio -- deploy/s);
    expect(result.output()).not.toContain('Live:');
  });

  it('a partly written address is not recorded, and running again writes all three', async () => {
    const result = await domain();
    result.fake.failOnce('vercel SITE_URL');
    const error = await run(result);
    expect(error?.message).toMatch(/Written: the GitHub variable SITE_URL/);
    expect(readState(result.ctx.root).siteUrl).toBe(SITE);
    expect(await run(result)).toBeUndefined();
    expect(adds(result)).toHaveLength(1);
    expect(result.fake.functionsOf(REF).get('ALLOWED_ORIGINS')).toBe(URL_);
  });
});

describe('the redirect between www and the address without it', () => {
  const redirects = (result: Result) => result.fake.writes.filter((write) => write.startsWith('vercel redirect'));
  const OFFER = /Also add example\.com, redirecting permanently \(308\) to www\.example\.com/;

  it.each([
    ['www.example.com', 'example.com'],
    ['example.com', 'www.example.com'],
    ['www.example.com.au', 'example.com.au'],
    ['example.co.uk', 'www.example.co.uk'],
  ])('pairs %s with %s', (given, other) => expect(counterpart(given)).toBe(other));

  it.each(['blog.example.com', 'a.b.example.org', 'www.com'])('offers none for %s', (name) => expect(counterpart(name)).toBeNull());

  it('asks first, and No adds nothing while the switch goes on', async () => {
    const result = await domain({ interactive: true, answers: [TOKEN, true, false, true] });
    expect(await run(result, { domain: DOMAIN })).toBeUndefined();
    expect(result.asked[2]?.message).toMatch(OFFER);
    expect(result.asked[2]?.initial).toBe(false);
    expect(redirects(result)).toEqual([]);
    expect(switched(result)).toBe(true);
    expect(result.output()).toMatch(/example\.com was not added.*redirect/is);
  });

  it('adds nothing twice when the other name already redirects', async () => {
    const domains = [{ name: 'site.vercel.app' }, { name: DOMAIN, verified: true }, { name: 'example.com', verified: true, redirect: DOMAIN }];
    const result = await domain({ platform: { domains } });
    expect(await run(result)).toBeUndefined();
    expect(redirects(result)).toEqual([]);
    expect(result.output()).toMatch(/example\.com already redirects to www\.example\.com/);
  });

  it('leaves another setup of the other name alone, and says what to change', async () => {
    const domains = [{ name: 'site.vercel.app' }, { name: DOMAIN, verified: true }, { name: 'example.com', verified: true }];
    const result = await domain({ platform: { domains } });
    expect(await run(result)).toBeUndefined();
    expect(redirects(result)).toEqual([]);
    expect(result.levels.some(([level, line]) => level === 'warn' && /example\.com is on the project .* does not redirect to www\.example\.com/.test(line))).toBe(true);
    expect(switched(result)).toBe(true);
  });

  it('a redirect that cannot be added does not stop the switch', async () => {
    const result = await domain();
    result.fake.failOnce(REDIRECT);
    expect(await run(result)).toBeUndefined();
    expect(result.output()).toMatch(/redirect for example\.com could not be set up.*Settings, Domains/is);
    expect(switched(result)).toBe(true);
  });

  it('before adding anything says what to do on the provider dashboards', async () => {
    const result = await domain({ interactive: true, answers: [TOKEN, false] });
    result.ctx.env = {};
    const atQuestion = outputAtQuestion(result, ADD);
    await run(result, { domain: DOMAIN });
    expect(atQuestion()).toMatch(/Vercel.*Settings, Domains.*example\.com.*DNS provider.*DNS only/is);
  });

  it('afterwards says what to check and how to go back', async () => {
    const result = await domain();
    await run(result);
    expect(result.output()).toMatch(/Check both addresses.*https:\/\/example\.com.*To go back/is);
  });
});

describe('back to *.vercel.app', () => {
  const ON_DOMAIN: PlatformOptions = { domains: [{ name: 'site.vercel.app' }, { name: DOMAIN }] };

  it('switches the three back to the vercel.app address and redeploys, adding and checking nothing', async () => {
    const result = await domain({ platform: ON_DOMAIN, state: { ...SET_UP, siteUrl: URL_, secrets: { setFor: { ...SET_UP.secrets.setFor, siteUrl: URL_ } } } });
    expect(await run(result, { default: true, yes: true })).toBeUndefined();
    expect(result.fake.writes).toEqual([...ORIGIN_WRITES, 'dispatch deploy.yml']);
    expect(result.fake.functionsOf(REF).get('ALLOWED_ORIGINS')).toBe(SITE);
    expect(readState(result.ctx.root).siteUrl).toBe(SITE);
    expect(result.output()).toMatch(/stays attached to the Vercel project/);
  });

  it('says what to do when the project has no vercel.app domain', async () => {
    const result = await domain({ platform: { domains: [{ name: DOMAIN }] } });
    expect((await run(result, { default: true, yes: true }))?.message).toMatch(/no \*?\.?vercel\.app domain/);
    expect(result.fake.writes).toEqual([]);
  });

  it('is offered at a terminal', async () => {
    const result = await domain({ interactive: true, platform: ON_DOMAIN, answers: ['default', TOKEN, true] });
    expect(await run(result, {})).toBeUndefined();
    expect(result.asked[0]?.values).toEqual(['custom', 'default', 'back']);
  });
});

describe('domain: what it needs', () => {
  it('at a terminal says what the token needs before asking for it', async () => {
    const result = await domain({ interactive: true, answers: [TOKEN, false] });
    result.ctx.env = {};
    await run(result, { domain: DOMAIN });
    expect(result.output()).toContain('Edge Function Secrets: Read-write');
  });

  it('without a pasted token says the one-command form never asks, and where it does', async () => {
    const result = await domain({ env: {} });
    expect((await run(result))?.message).toMatch(/never asks, even in a terminal.*npm run portfolio`.*menu/s);
  });

  it.each([
    [{ domain: 'https://SENTINEL.com' }],
    [{ domain: 'SENTINEL' }],
    [{ domain: '--force' }],
    [{ domain: 'sentinel.vercel.app' }],
    [{ domain: DOMAIN, default: true }],
    [{ domain: DOMAIN, wait: 'SENTINEL' }],
    [{ domain: DOMAIN, wait: '1000' }],
  ])('refuses %j before any call, without repeating it', async (flags) => {
    const result = await domain();
    const error = await run(result, { ...flags, yes: true });
    expect(error).toBeInstanceOf(UsageError);
    expect(error?.message).not.toMatch(/SENTINEL|sentinel/);
    expect(result.fake.calls).toEqual([]);
  });

  it('without a terminal needs --domain or --default, and --yes, and writes nothing without them', async () => {
    const result = await domain();
    expect((await run(result, { yes: true }))?.message).toMatch(/--domain/);
    const unconfirmed = await run(result, { domain: DOMAIN });
    expect(unconfirmed).toBeInstanceOf(MissingFlagError);
    expect(result.fake.writes).toEqual([]);
  });

  it('without the access token it changes nothing', async () => {
    const result = await domain({ env: {} });
    expect((await run(result))?.message).toMatch(/SUPABASE_ACCESS_TOKEN/);
    expect(result.fake.writes).toEqual([]);
  });

  it('a refused token stops before the domain is added, and is not shown', async () => {
    const result = await domain({ env: { SUPABASE_ACCESS_TOKEN: 'sbp_SENTINELwrong' } });
    const error = await run(result);
    expect(error?.message).toMatch(/HTTP 401/);
    expect(result.fake.writes).toEqual([]);
    noTokenShown(result, error);
  });

  it('needs the earlier steps', async () => {
    const result = await domain({ state: { github: { repo: REPO } } });
    expect((await run(result))?.message).toMatch(/npm run portfolio -- /);
    expect(result.fake.writes).toEqual([]);
  });
});

describe('domain: honest about the site, and only on what the secrets were set for', () => {
  it('does not call the new address live when the live corpus cannot be read, and gives the run', async () => {
    const result = await domain();
    const broken = async (): Promise<never> => {
      throw new Error("read active version: Could not find the table 'public.corpus_versions' in the schema cache");
    };
    result.db.getActive = broken;
    result.db.activeVersionId = broken;
    const error = await run(result);
    expect(error?.message).toMatch(/whether the site was built is not known/i);
    expect(error?.message).toContain('already switched to https://www.example.com');
    expect(error?.message).toContain('/actions/runs/42');
    expect(result.output()).not.toContain('Live:');
  });

  it('says the site was not built when there is no active corpus', async () => {
    const result = await domain({ corpus: 'none' });
    expect((await run(result))?.message).toMatch(/site was not built/);
    expect(result.output()).not.toContain('Live:');
  });

  it('refuses, before adding anything, when the secrets were set for another Supabase project', async () => {
    const result = await domain({ state: { ...SET_UP, supabase: { ref: 'otherref', name: 'new db', orgId: 'o1' } } });
    expect((await run(result))?.message).toMatch(/another Supabase project.*npm run portfolio -- secrets/is);
    expect(result.fake.writes).toEqual([]);
  });

  // half the places name the new address: neither the secrets record nor a deploy may count on them
  it('a partly written switch drops the secrets record, so Deploy refuses until the switch is finished', async () => {
    const result = await domain();
    result.fake.failOnce('function ALLOWED_ORIGINS');
    await run(result);
    expect(readState(result.ctx.root).secrets?.setFor).toBeUndefined();
    const deploy = await deployStep.run(result.ctx, { yes: true }).then(() => undefined, (e: unknown) => e as Error);
    expect(deploy?.message).toMatch(/address switch did not finish.*npm run portfolio`, then Settings, Domain/is);
    expect(result.fake.writes).not.toContain('dispatch deploy.yml');

    // run again, it finishes, and the record is back with the new address
    expect(await run(result)).toBeUndefined();
    expect(readState(result.ctx.root).secrets?.setFor).toEqual({ ...SET_UP.secrets.setFor, siteUrl: URL_ });
    expect(readState(result.ctx.root).secrets?.switching).toBeUndefined();
  });

  // nothing was written yet, so the three places still agree and the record still holds
  it.each([
    ['the repo cannot be seen', (result: Result) => void (result.ctx.github.findRepo = async () => null)],
    ['the Vercel variables cannot be listed', (result: Result) => void (result.ctx.vercel.envNames = async () => Promise.reject(new Error('vercel is down')))],
  ])('a switch that stops before its first write (%s) keeps the secrets record, so Deploy is not refused', async (_why, breakIt) => {
    const result = await domain();
    const verify = result.ctx.vercel.domainsVerify;
    // broken only once the domain is verified: every earlier check has passed
    result.ctx.vercel.domainsVerify = async (...args) => {
      const verified = await verify(...args);
      breakIt(result);
      return verified;
    };
    expect(await run(result)).toBeInstanceOf(Error);
    expect(switched(result)).toBe(false);
    expect(readState(result.ctx.root).secrets).toEqual(SET_UP.secrets);
    expect(readState(result.ctx.root).siteUrl).toBe(SITE);
  });

  it('a half-finished switch does not carry over to another Supabase project', async () => {
    const result = await domain();
    result.fake.failOnce('function ALLOWED_ORIGINS');
    await run(result);
    writeState(result.ctx.root, { supabase: { ref: 'otherref', name: 'new db', orgId: 'o1' } });
    const writes = result.fake.writes.length;
    expect((await run(result))?.message).toMatch(/another Supabase project/);
    expect(result.fake.writes).toHaveLength(writes);
  });
});
