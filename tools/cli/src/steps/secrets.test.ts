import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeRunner, type FakeCall } from '@portfolio/platform-tools/fakes';
import { readState, writeState, type State } from '@portfolio/platform-tools/state';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../cli';
import { CancelledError, IncompleteError, MissingFlagError, UsageError } from '../step';
import { fakeContext, removeTempRoots, type FakeOptions } from '../testkit';
import { platforms, POOLER, PROJECT, REF, REPO, serviceKeyOf, SITE, type PlatformOptions } from '../testPlatforms';
import { STEPS } from '.';
import { secretsStep } from './secrets';

afterEach(removeTempRoots);

/** Typed or exported by the user. The database password has characters that need care. */
const SENT = {
  access: 'sbp_SENTINELaccess1111',
  vercel: 'SENTINELvercel2222',
  password: 'SENTINEL pa#ss"w\\ord 3333',
  provider: 'sk-ant-SENTINELprovider4444',
};
const ENV = { SUPABASE_ACCESS_TOKEN: SENT.access, VERCEL_TOKEN: SENT.vercel, SUPABASE_DB_PASSWORD: SENT.password, ANTHROPIC_API_KEY: SENT.provider };
/** The pastes of a first setup, and the yes to writing them. */
const PASTES = [SENT.access, SENT.vercel, SENT.password, SENT.provider, true];
/** With the yes to creating the environment, which comes before any paste. */
const FRESH = [true, ...PASTES];

const GITHUB_SECRETS = ['SUPABASE_ACCESS_TOKEN', 'SUPABASE_PROJECT_REF', 'SUPABASE_DB_PASSWORD', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'VERCEL_TOKEN', 'VERCEL_ORG_ID', 'VERCEL_PROJECT_ID'];
const SAVED: Partial<State> = { github: { repo: REPO }, supabase: { ref: REF, name: 'db', orgId: 'o1' }, vercel: PROJECT, siteUrl: SITE };

/** Everything set by an earlier setup, with values this run does not know. */
const EXISTING: PlatformOptions = {
  github: Object.fromEntries(GITHUB_SECRETS.map((name) => [name, `old-${name}`])),
  vercel: { SUPABASE_URL: 'old-url', SUPABASE_SERVICE_ROLE_KEY: 'old-key', SITE_URL: 'https://old.example' },
  functions: { ANTHROPIC_API_KEY: 'old-provider', IP_HASH_SALT: 'old-salt-0123456789', ALLOWED_ORIGINS: 'https://old.example' },
};

type Fake = ReturnType<typeof platforms>;

function on(fake: Fake, options: FakeOptions & { state?: Partial<State> } = {}) {
  const { state = SAVED, ...rest } = options;
  const result = fakeContext({ ...rest, run: fake.run, fetch: fake.fetch });
  writeState(result.ctx.root, state);
  return result;
}
const scripted = (fake: Fake, options: Parameters<typeof on>[1] = {}) => on(fake, { interactive: false, env: ENV, ...options });
type Result = ReturnType<typeof on>;

const filesUnder = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)]));

/** Nothing secret on screen, in an error, in a prompt, in any argv or child environment, in a URL or in a file. */
function assertNoLeak(fake: Fake, result: Result, error?: unknown, calls: Array<{ args: string[]; opts?: { env?: Record<string, string | undefined> } | undefined }> = fake.calls) {
  const salt = fake.functionsOf(REF).get('IP_HASH_SALT');
  const failure = error instanceof Error ? `${error.message}\n${error.stack}\n${JSON.stringify(error)}\n${String(error.cause ?? '')}` : '';
  const seen = [
    result.output(),
    failure,
    JSON.stringify(result.asked),
    JSON.stringify(calls.map((c) => [c.args, c.opts?.env])),
    JSON.stringify(fake.api.requests.map((r) => r.url)),
    ...filesUnder(result.ctx.root).map((file) => readFileSync(file, 'utf8')),
  ].join('\n');
  expect(seen).not.toContain('SENTINEL');
  if (salt && !salt.startsWith('old-')) expect(seen).not.toContain(salt);
}

const run = (result: Result, flags = {}) => secretsStep.run(result.ctx, flags).then(() => undefined, (e: unknown) => e as Error);

describe('secrets step: a first setup', () => {
  it('writes every value to its place', async () => {
    const fake = platforms();
    const result = on(fake, { answers: [...FRESH] });
    await secretsStep.run(result.ctx, {});
    expect(Object.fromEntries(fake.state.github)).toEqual({
      SUPABASE_ACCESS_TOKEN: SENT.access,
      SUPABASE_PROJECT_REF: REF,
      SUPABASE_DB_PASSWORD: SENT.password,
      SUPABASE_URL: `https://${REF}.supabase.co`,
      SUPABASE_SERVICE_ROLE_KEY: serviceKeyOf(REF),
      VERCEL_TOKEN: SENT.vercel,
      VERCEL_ORG_ID: PROJECT.orgId,
      VERCEL_PROJECT_ID: PROJECT.projectId,
    });
    expect(Object.fromEntries(fake.state.variables)).toEqual({ SITE_URL: SITE, SUPABASE_POOLER_HOST: POOLER });
    expect(Object.fromEntries(fake.state.vercel)).toEqual({
      SUPABASE_URL: { value: `https://${REF}.supabase.co`, sensitive: false },
      SUPABASE_SERVICE_ROLE_KEY: { value: serviceKeyOf(REF), sensitive: true },
      SITE_URL: { value: SITE, sensitive: false },
    });
    expect(Object.fromEntries(fake.functionsOf(REF))).toEqual({ ANTHROPIC_API_KEY: SENT.provider, IP_HASH_SALT: expect.any(String), ALLOWED_ORIGINS: SITE });
    expect(result.asked.map((a) => a.kind)).toEqual(['confirm', 'password', 'password', 'password', 'password', 'confirm']);
    expect(result.asked[0]?.message).toContain(`Create the GitHub environment production on ${REPO}`);
    expect(result.asked.at(-1)?.initial).toBe(false);
    // these secrets are what arms the deploy workflow, so the question says so
    expect(result.asked.at(-1)?.message).toContain(`every push to ${REPO} main that passes CI deploys`);
    // where to reset a forgotten database password
    expect(result.asked[3]?.message).toContain(`https://supabase.com/dashboard/project/${REF}/database/settings`);
    expect(readState(result.ctx.root).secrets).toEqual({
      dbPasswordFor: { repo: REPO, ref: REF },
      accessTokenFor: { repo: REPO, ref: REF },
      vercelTokenFor: { repo: REPO, orgId: PROJECT.orgId, projectId: PROJECT.projectId },
      setFor: { repo: REPO, ref: REF, projectId: PROJECT.projectId, siteUrl: SITE },
    });
    assertNoLeak(fake, result);
  });

  it('salt is 43 base64url chars', async () => {
    const salts = [];
    for (let i = 0; i < 2; i++) {
      const fake = platforms();
      await secretsStep.run(on(fake, { answers: [...FRESH] }).ctx, {});
      salts.push(fake.functionsOf(REF).get('IP_HASH_SALT'));
    }
    expect(salts[0]).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(salts[1]).not.toBe(salts[0]);
  });

  it('no secret appears in any runner arg', async () => {
    const json = ['--output-format', 'json'];
    const projectCall = { tool: 'vercel' as const, args: ['api', '/v9/projects/prj_site?teamId=team_9', '--raw'], stdout: JSON.stringify({ id: PROJECT.projectId, name: PROJECT.name, accountId: PROJECT.orgId }) };
    const envList = { tool: 'vercel' as const, args: ['api', '/v10/projects/prj_site/env?teamId=team_9', '--raw'], stdout: '{"envs":[]}' };
    const secretSet = (name: string): FakeCall => ({ tool: 'gh', args: ['secret', 'set', name, '--env', 'production', '--repo', REPO] });
    const variableSet = (name: string): FakeCall => ({ tool: 'gh', args: ['variable', 'set', name, '--env', 'production', '--repo', REPO] });
    const envAdd = (name: string, sensitivity: string): FakeCall => ({ tool: 'vercel', args: ['env', 'add', name, '--environment', 'production', sensitivity, '--force', '--yes'] });
    const runner = fakeRunner([
      projectCall,
      envList,
      { tool: 'gh', args: ['repo', 'view', REPO, '--json', 'nameWithOwner,owner,visibility,url,isEmpty,viewerCanAdminister'], stdout: JSON.stringify({ nameWithOwner: REPO, owner: { login: 'me' }, visibility: 'PUBLIC', viewerCanAdminister: true }) },
      { tool: 'supabase', args: ['secrets', 'list', `--remote=${REF}`, ...json], stdout: '[]' },
      { tool: 'supabase', args: ['projects', 'api-keys', `--remote=${REF}`, '--reveal', ...json], stdout: JSON.stringify([{ type: 'secret', api_key: serviceKeyOf(REF) }]) },
      { tool: 'gh', args: ['api', `repos/${REPO}/environments/production`, '--silent'], stderr: 'gh: Not Found (HTTP 404)', code: 1 },
      { tool: 'gh', args: ['api', '--method', 'PUT', `repos/${REPO}/environments/production`] },
      ...GITHUB_SECRETS.map(secretSet),
      variableSet('SUPABASE_POOLER_HOST'),
      envAdd('SUPABASE_URL', '--no-sensitive'),
      envAdd('SUPABASE_SERVICE_ROLE_KEY', '--sensitive'),
      variableSet('SITE_URL'),
      envAdd('SITE_URL', '--no-sensitive'),
      // this clone has no origin, so git cannot compare with main and gh is asked for main's model.yaml
      { tool: 'gh', args: ['api', `repos/${REPO}/contents/content/assistant/model.yaml?ref=main`, '-H', 'Accept: application/vnd.github.raw'], stderr: 'gh: Not Found (HTTP 404)', code: 1 },
    ]);
    const fake = platforms();
    const result = fakeContext({ answers: [...FRESH], run: runner, fetch: fake.fetch });
    writeState(result.ctx.root, SAVED);
    await secretsStep.run(result.ctx, {});
    runner.done();
    const args = JSON.stringify(runner.calls.map((c) => c.args));
    for (const value of [...Object.values(SENT), serviceKeyOf(REF), fake.functionsOf(REF).get('IP_HASH_SALT')!]) {
      expect(args).not.toContain(value);
      expect(args).not.toContain(JSON.stringify(value).slice(1, -1));
    }
    // they travel on stdin, marked for redaction
    for (const [name, value] of [['SUPABASE_ACCESS_TOKEN', SENT.access], ['SUPABASE_DB_PASSWORD', SENT.password], ['VERCEL_TOKEN', SENT.vercel], ['SUPABASE_SERVICE_ROLE_KEY', serviceKeyOf(REF)]]) {
      const call = runner.calls.find((c) => c.args[0] === 'secret' && c.args[2] === name);
      expect(call?.opts?.input).toBe(value);
      expect(call?.opts?.secrets).toContain(value);
    }
    expect(runner.calls.find((c) => c.args[2] === 'SUPABASE_SERVICE_ROLE_KEY' && c.tool === 'vercel')?.opts?.input).toBe(serviceKeyOf(REF));
    assertNoLeak(fake, result, undefined, runner.calls);
  });

  it('creates the production environment before the first secret, and never rewrites one that exists', async () => {
    const missing = platforms();
    await secretsStep.run(on(missing, { answers: [...FRESH] }).ctx, {});
    expect(missing.writes[0]).toBe('github environment');
    // the PUT also updates, and could reset the owner's protection rules
    const there = platforms({ environment: true });
    await secretsStep.run(on(there, { answers: [...PASTES] }).ctx, {});
    expect(there.writes).not.toContain('github environment');
  });

  it('says which names are set and which are missing, on all three platforms', async () => {
    const fake = platforms({ github: { VERCEL_TOKEN: 'x' }, vercel: { SITE_URL: 'x' }, functions: { IP_HASH_SALT: 'old-salt-0123456789' } });
    const result = on(fake, { answers: [SENT.access, 'keep', SENT.password, SENT.provider, 'keep', true] });
    await secretsStep.run(result.ctx, {});
    const out = result.output();
    expect(out).toMatch(/GitHub.*\n.*set: VERCEL_TOKEN\n.*missing: SUPABASE_ACCESS_TOKEN, /);
    expect(out).toMatch(/Vercel.*\n.*set: SITE_URL\n.*missing: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY/);
    expect(out).toMatch(/function.*\n.*set: IP_HASH_SALT\n.*missing: ANTHROPIC_API_KEY, ALLOWED_ORIGINS/);
  });

  it('the provider key follows the chat provider, whatever the judge uses', async () => {
    const fake = platforms();
    const result = scripted(fake, { env: { ...ENV, OPENROUTER_API_KEY: 'sk-or-SENTINEL', OPENAI_API_KEY: 'sk-SENTINELjudge' } });
    mkdirSync(join(result.ctx.root, 'content/assistant'), { recursive: true });
    writeFileSync(join(result.ctx.root, 'content/assistant/model.yaml'), 'chat:\n  provider: openrouter\njudge:\n  provider: openai\n');
    await secretsStep.run(result.ctx, { yes: true });
    expect([...fake.functionsOf(REF).keys()].sort()).toEqual(['ALLOWED_ORIGINS', 'IP_HASH_SALT', 'OPENROUTER_API_KEY']);
    expect(fake.functionsOf(REF).get('OPENROUTER_API_KEY')).toBe('sk-or-SENTINEL');
    expect(JSON.stringify(fake.api.requests)).not.toContain('SENTINELjudge');
  });

  it('asks again for a pasted value that cannot be right, without repeating it', async () => {
    const fake = platforms();
    const result = on(fake, { answers: [true, '', 'SENTINEL two words', `  ${SENT.access}  `, SENT.vercel, '   ', 'SENTINEL\nbroken', SENT.password, SENT.provider, true] });
    await secretsStep.run(result.ctx, {});
    expect(fake.state.github.get('SUPABASE_ACCESS_TOKEN')).toBe(SENT.access);
    expect(fake.state.github.get('SUPABASE_DB_PASSWORD')).toBe(SENT.password);
    assertNoLeak(fake, result);
  });
});

describe('secrets step: keep or replace', () => {
  const kept = (fake: Fake) => ({
    access: fake.state.github.get('SUPABASE_ACCESS_TOKEN'),
    vercel: fake.state.github.get('VERCEL_TOKEN'),
    password: fake.state.github.get('SUPABASE_DB_PASSWORD'),
    provider: fake.functionsOf(REF).get('ANTHROPIC_API_KEY'),
    salt: fake.functionsOf(REF).get('IP_HASH_SALT'),
  });
  const OLD = { access: 'old-SUPABASE_ACCESS_TOKEN', vercel: 'old-VERCEL_TOKEN', password: 'old-SUPABASE_DB_PASSWORD', provider: 'old-provider', salt: 'old-salt-0123456789' };

  it('existing secret kept when the user picks keep', async () => {
    const fake = platforms(EXISTING);
    const result = on(fake, { answers: [SENT.access, 'keep', 'keep', 'keep', 'keep', 'keep', true] });
    await secretsStep.run(result.ctx, {});
    expect(kept(fake)).toEqual(OLD);
    for (const name of ['SUPABASE_ACCESS_TOKEN', 'VERCEL_TOKEN', 'SUPABASE_DB_PASSWORD']) expect(fake.writes).not.toContain(`github secret ${name}`);
    expect(fake.writes.filter((w) => w.startsWith('function'))).toEqual(['function ALLOWED_ORIGINS']);
    // keep is what Enter picks
    for (const asked of result.asked.filter((a) => a.kind === 'select')) expect(asked.values).toEqual(['keep', 'replace']);
    assertNoLeak(fake, result);
  });

  // a saved value cannot be read back, so one that names a project is never "kept": it could name the old one
  it('values that come from your projects are always written again', async () => {
    const fake = platforms(EXISTING);
    await secretsStep.run(on(fake, { answers: [SENT.access, 'keep', 'keep', 'keep', 'keep', 'keep', true] }).ctx, {});
    expect(fake.state.github.get('SUPABASE_PROJECT_REF')).toBe(REF);
    expect(fake.state.github.get('SUPABASE_URL')).toBe(`https://${REF}.supabase.co`);
    expect(fake.state.github.get('SUPABASE_SERVICE_ROLE_KEY')).toBe(serviceKeyOf(REF));
    expect(fake.state.github.get('VERCEL_ORG_ID')).toBe(PROJECT.orgId);
    expect(fake.state.github.get('VERCEL_PROJECT_ID')).toBe(PROJECT.projectId);
    expect(fake.state.variables.get('SITE_URL')).toBe(SITE);
    expect(fake.state.vercel.get('SUPABASE_SERVICE_ROLE_KEY')?.value).toBe(serviceKeyOf(REF));
    expect(fake.state.vercel.get('SITE_URL')?.value).toBe(SITE);
    expect(fake.functionsOf(REF).get('ALLOWED_ORIGINS')).toBe(SITE);
  });

  it('replace takes a newly pasted value, and the access token is the one already pasted', async () => {
    const fake = platforms(EXISTING);
    const result = on(fake, { answers: [SENT.access, 'replace', 'replace', SENT.vercel, 'replace', SENT.password, 'replace', SENT.provider, 'replace', true] });
    await secretsStep.run(result.ctx, {});
    expect(kept(fake)).toEqual({ access: SENT.access, vercel: SENT.vercel, password: SENT.password, provider: SENT.provider, salt: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    assertNoLeak(fake, result);
  });

  it('--yes alone never replaces a secret, whatever the environment holds', async () => {
    const fake = platforms(EXISTING);
    const result = scripted(fake);
    await secretsStep.run(result.ctx, { yes: true });
    expect(kept(fake)).toEqual(OLD);
    assertNoLeak(fake, result);
  });

  it('--replace replaces only what it names', async () => {
    const fake = platforms(EXISTING);
    const result = scripted(fake);
    await secretsStep.run(result.ctx, { yes: true, replace: 'VERCEL_TOKEN, ANTHROPIC_API_KEY' });
    expect(kept(fake)).toEqual({ ...OLD, vercel: SENT.vercel, provider: SENT.provider });
    assertNoLeak(fake, result);
  });

  it('--replace IP_HASH_SALT makes a new salt', async () => {
    const fake = platforms(EXISTING);
    await secretsStep.run(scripted(fake).ctx, { yes: true, replace: 'IP_HASH_SALT' });
    expect(kept(fake)).toEqual({ ...OLD, salt: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
  });

  // the Keep or Replace question carries the notice, and a salt replaced by name is never asked about
  it('a salt replaced by name, as Settings does, still says that it restarts every visitor\'s rate limit, before the summary', async () => {
    const fake = platforms(EXISTING);
    const result = on(fake, { answers: [SENT.access, 'keep', 'keep', 'keep', 'keep', true] });
    let atSummary = '';
    const confirm = result.ctx.ui.confirm;
    result.ctx.ui.confirm = async (message, initial) => ((atSummary = result.output()), confirm(message, initial));
    await secretsStep.run(result.ctx, { replace: 'IP_HASH_SALT' });
    expect(atSummary).toMatch(/IP_HASH_SALT.*new one restarts every visitor's rate limit/);
    const unattended = scripted(platforms(EXISTING));
    await secretsStep.run(unattended.ctx, { yes: true, replace: 'IP_HASH_SALT' });
    expect(unattended.output()).toMatch(/IP_HASH_SALT.*new one restarts every visitor's rate limit/);
    // a first salt restarts nothing
    const first = scripted(platforms());
    await secretsStep.run(first.ctx, { yes: true });
    expect(first.output()).not.toMatch(/restarts every visitor/);
  });

  it.each(['SENTINELpasted-by-mistake', 'VERCEL_TOKEN,SUPABASE_URL', ''])('refuses --replace %j before any call, without repeating it', async (replace) => {
    const fake = platforms(EXISTING);
    const result = scripted(fake);
    const error = await run(result, { yes: true, replace });
    expect(error).toBeInstanceOf(UsageError);
    expect(error?.message).toContain('IP_HASH_SALT');
    expect(fake.calls).toEqual([]);
    assertNoLeak(fake, result, error);
  });

  it.each(Object.keys(ENV))('without %s it exits 2 naming it, before writing anything', async (name) => {
    const fake = platforms({ environment: true });
    const result = scripted(fake, { env: { ...ENV, [name]: undefined } });
    const error = await run(result, { yes: true });
    expect(error).toBeInstanceOf(UsageError);
    expect(error?.message).toContain(name);
    expect(fake.writes).toEqual([]);
    assertNoLeak(fake, result, error);
  });

  it('a replacement without its variable exits 2 naming it', async () => {
    const fake = platforms(EXISTING);
    const error = await run(scripted(fake, { env: { SUPABASE_ACCESS_TOKEN: SENT.access } }), { yes: true, replace: 'VERCEL_TOKEN' });
    expect(error).toBeInstanceOf(UsageError);
    expect(error?.message).toContain('VERCEL_TOKEN');
    expect(fake.writes).toEqual([]);
  });

  it('a variable with spaces or line breaks is refused without being repeated', async () => {
    const fake = platforms({ environment: true });
    const result = scripted(fake, { env: { ...ENV, VERCEL_TOKEN: 'SENTINEL one\nSENTINEL two' } });
    const error = await run(result, { yes: true });
    expect(error).toBeInstanceOf(UsageError);
    expect(error?.message).toContain('VERCEL_TOKEN');
    expect(fake.writes).toEqual([]);
    assertNoLeak(fake, result, error);
  });

  it.each([true, false])('without a terminal it needs --yes, before writing anything (environment there: %s)', async (environment) => {
    const fake = platforms({ environment });
    const result = scripted(fake);
    const error = await run(result);
    expect(error).toBeInstanceOf(MissingFlagError);
    expect(error?.message).toContain('--yes');
    expect(fake.writes).toEqual([]);
    assertNoLeak(fake, result, error);
  });

  it('saying no to the summary writes nothing, and records only the replacement that was asked for', async () => {
    const fake = platforms(EXISTING);
    const result = on(fake, { answers: [SENT.access, 'keep', 'replace', SENT.vercel, 'keep', 'keep', 'keep', false] });
    const error = await run(result);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(fake.writes).toEqual([]);
    expect(readState(result.ctx.root).secrets).toEqual({ replacing: ['VERCEL_TOKEN'], replacingAt: { VERCEL_TOKEN: [REPO] } });
  });

  it('cancelling at a prompt writes nothing', async () => {
    const fake = platforms({ environment: true });
    const result = on(fake);
    result.ctx.ui.password = async () => Promise.reject(new CancelledError());
    expect(await run(result)).toBeInstanceOf(CancelledError);
    expect(fake.writes).toEqual([]);
  });
});

describe('secrets step: the database password', () => {
  const handoff = (ref: string) => ({ dbPassword: { ref, value: 'SENTINELfresh-password' } });

  it('takes the password of the project this run created, over an older one, and then forgets it', async () => {
    const fake = platforms(EXISTING);
    const result = on(fake, { handoff: handoff(REF), answers: [SENT.access, 'keep', 'keep', 'keep', 'keep', true] });
    await secretsStep.run(result.ctx, {});
    expect(fake.state.github.get('SUPABASE_DB_PASSWORD')).toBe('SENTINELfresh-password');
    // a later run in this process must not put it back over one set since
    expect(result.ctx.handoff.dbPassword).toBeUndefined();
    assertNoLeak(fake, result);
  });

  it('never uses the password of another project', async () => {
    const fake = platforms();
    const result = on(fake, { handoff: handoff('otherref'), answers: [...FRESH] });
    await secretsStep.run(result.ctx, {});
    expect(fake.state.github.get('SUPABASE_DB_PASSWORD')).toBe(SENT.password);
    assertNoLeak(fake, result);
  });

  const MOVED: Partial<State> = { ...SAVED, secrets: { dbPasswordFor: { repo: REPO, ref: 'oldref' }, setFor: { repo: REPO, ref: 'oldref', projectId: PROJECT.projectId, siteUrl: SITE } } };

  it('after the Supabase project changed, the saved password cannot be kept', async () => {
    const fake = platforms({ ...EXISTING, functions: {} });
    const result = on(fake, { state: MOVED, answers: [SENT.access, 'keep', 'keep', SENT.password, SENT.provider, true] });
    await secretsStep.run(result.ctx, {});
    expect(fake.state.github.get('SUPABASE_DB_PASSWORD')).toBe(SENT.password);
    // the new project's function has nothing yet
    expect(fake.functionsOf(REF).get('IP_HASH_SALT')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.output()).toMatch(/database password.*another project/i);
    expect(readState(result.ctx.root).secrets?.dbPasswordFor).toEqual({ repo: REPO, ref: REF });
    assertNoLeak(fake, result);
  });

  it('without a terminal that replacement needs both the flag and the variable', async () => {
    const fake = platforms(EXISTING);
    const error = await run(scripted(fake, { state: MOVED }), { yes: true });
    expect(error).toBeInstanceOf(UsageError);
    expect(error?.message).toContain('--replace SUPABASE_DB_PASSWORD');
    expect(fake.writes).toEqual([]);
    await secretsStep.run(scripted(fake, { state: MOVED }).ctx, { yes: true, replace: 'SUPABASE_DB_PASSWORD' });
    expect(fake.state.github.get('SUPABASE_DB_PASSWORD')).toBe(SENT.password);
  });

  it('after a password write that did not finish, it is asked for again', async () => {
    const fake = platforms(EXISTING);
    const first = on(fake, { answers: [SENT.access, 'keep', 'keep', 'replace', SENT.password, 'keep', 'keep', true] });
    fake.failOnce('github secret SUPABASE_DB_PASSWORD');
    expect(await run(first)).toBeInstanceOf(IncompleteError);
    const second = on(fake, { root: first.ctx.root, state: {}, answers: [SENT.access, 'keep', 'keep', SENT.password, 'keep', 'keep', true] });
    await secretsStep.run(second.ctx, {});
    expect(fake.state.github.get('SUPABASE_DB_PASSWORD')).toBe(SENT.password);
  });
});

describe('secrets step: a failure part-way (Review Focus 4)', () => {
  it.each([
    'github secret SUPABASE_ACCESS_TOKEN',
    'github secret VERCEL_TOKEN',
    'github variable SUPABASE_POOLER_HOST',
    'vercel SUPABASE_SERVICE_ROLE_KEY',
    'function ANTHROPIC_API_KEY',
    'vercel SITE_URL',
    'function ALLOWED_ORIGINS',
  ])('a re-run after a failure mid-way sets only the missing ones (%s)', async (failing) => {
    const fake = platforms();
    const first = scripted(fake);
    fake.failOnce(failing);
    const error = await run(first, { yes: true });
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(/Written: .*\nNot written: .*\n/);
    expect(error?.message).toMatch(/run this step again/i);
    const have = () => ({
      access: fake.state.github.has('SUPABASE_ACCESS_TOKEN'),
      vercel: fake.state.github.has('VERCEL_TOKEN'),
      password: fake.state.github.has('SUPABASE_DB_PASSWORD'),
      provider: fake.functionsOf(REF).has('ANTHROPIC_API_KEY'),
      salt: fake.functionsOf(REF).has('IP_HASH_SALT'),
    });
    const before = have();
    const salt = fake.functionsOf(REF).get('IP_HASH_SALT');
    const written = fake.writes.length;
    assertNoLeak(fake, first, error);

    // only the variables of what is missing are given, besides the token the step itself works with
    const env = {
      SUPABASE_ACCESS_TOKEN: SENT.access,
      ...(!before.vercel && { VERCEL_TOKEN: SENT.vercel }),
      ...(!before.password && { SUPABASE_DB_PASSWORD: SENT.password }),
      ...(!before.provider && { ANTHROPIC_API_KEY: SENT.provider }),
    };
    await secretsStep.run(scripted(fake, { root: first.ctx.root, env }).ctx, { yes: true });
    const again = fake.writes.slice(written);
    expect(again.includes('github secret SUPABASE_ACCESS_TOKEN')).toBe(!before.access);
    expect(again.includes('github secret VERCEL_TOKEN')).toBe(!before.vercel);
    expect(again.includes('github secret SUPABASE_DB_PASSWORD')).toBe(!before.password);
    expect(again.includes('function ANTHROPIC_API_KEY+IP_HASH_SALT')).toBe(!before.provider);
    expect(have()).toEqual({ access: true, vercel: true, password: true, provider: true, salt: true });
    if (salt) expect(fake.functionsOf(REF).get('IP_HASH_SALT')).toBe(salt);
    expect(await secretsStep.detect(first.ctx)).toBe('done');
  });

  // the earlier "finished" record would match again after switching back, while GitHub holds a mix of two projects
  it('a run that stops takes back the record of the last finished one', async () => {
    const fake = platforms();
    const first = scripted(fake);
    await secretsStep.run(first.ctx, { yes: true });
    fake.failOnce('github variable SUPABASE_POOLER_HOST');
    expect(await run(scripted(fake, { root: first.ctx.root }), { yes: true })).toBeInstanceOf(IncompleteError);
    expect(readState(first.ctx.root).secrets?.setFor).toBeUndefined();
    expect(await secretsStep.detect(first.ctx)).not.toBe('done');
  });
});

describe('secrets step: stopping before anything is written', () => {
  const refuses = async (fake: Fake, result: Result, message: RegExp, flags = {}) => {
    const error = await run(result, flags);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(message);
    expect(fake.writes).toEqual([]);
    assertNoLeak(fake, result, error);
  };

  it('with no Vercel CLI, before any question', async () => {
    const fake = platforms({ vercelInstalled: false });
    const result = on(fake);
    await refuses(fake, result, /vercel is not installed.*npm run setup.*Nothing was changed/s);
    expect(result.asked).toEqual([]);
  });

  it('without admin rights on the repo', async () => {
    const fake = platforms({ admin: false });
    const result = on(fake);
    await refuses(fake, result, /no admin rights on me\/site/);
    expect(result.asked).toEqual([]);
  });

  it('when the access token cannot manage the project', async () => {
    const fake = platforms({ environment: true });
    fake.api.token = 'sbp_the-right-one';
    await refuses(fake, on(fake, { answers: [SENT.access] }), /HTTP 401/);
  });

  it.each([
    [{ github: undefined }, /npm run portfolio -- github/],
    [{ supabase: undefined }, /npm run portfolio -- supabase/],
    [{ vercel: undefined }, /npm run portfolio -- vercel/],
    [{ siteUrl: undefined }, /npm run portfolio -- vercel/],
  ])('when an earlier step is missing (%j)', async (missing, message) => {
    const fake = platforms();
    await refuses(fake, on(fake, { state: { ...SAVED, ...missing } as unknown as Partial<State> }), message);
    expect(fake.calls).toEqual([]);
  });

  it('when the saved site URL is not a bare https origin', async () => {
    const fake = platforms();
    const error = await run(on(fake, { state: { ...SAVED, siteUrl: `${SITE}/` } }));
    expect(error?.message).toMatch(/no path and no trailing slash/);
    expect(fake.calls).toEqual([]);
  });
});

describe('secrets step: nothing a platform replies with can show a secret', () => {
  const echo = `bad input: ${Object.values(SENT).join(' ')} ${serviceKeyOf(REF)}`;

  it('a failed secret write shows only the exit code', async () => {
    const fake = platforms();
    const result = scripted(fake);
    fake.failOnce('github secret SUPABASE_PROJECT_REF', echo);
    const error = await run(result, { yes: true });
    expect(error?.message).toMatch(/gh secret set SUPABASE_PROJECT_REF failed \(exit 1\)/);
    expect(error?.message).not.toContain('bad input');
    assertNoLeak(fake, result, error);
  });

  it.each(['github variable SUPABASE_POOLER_HOST', 'vercel SUPABASE_URL', 'vercel SITE_URL'])('a CLI that quotes other secrets in its error (%s)', async (failing) => {
    const fake = platforms();
    const result = scripted(fake);
    fake.failOnce(failing, echo);
    const error = await run(result, { yes: true });
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toContain('bad input: *** ***');
    assertNoLeak(fake, result, error);
  });

  it.each([
    ['echoes the request', (init: RequestInit) => new Response(String(init.body).slice(0, 60), { status: 400 })],
    ['answers 200 with something that is not JSON', (init: RequestInit) => new Response(`ok ${String(init.body)}`, { status: 200 })],
    ['drops the connection, quoting the request', (init: RequestInit): Response => {
      throw new Error(`socket closed while sending ${String(init.body)}`);
    }],
  ])('a Management API that %s', async (_what, answer) => {
    const fake = platforms();
    const result = scripted(fake);
    fake.api.reply = (_url, init) => (init.method === 'POST' ? answer(init) : undefined);
    const error = await run(result, { yes: true });
    expect(error).toBeInstanceOf(IncompleteError);
    assertNoLeak(fake, result, error);
    // not even a part of one
    expect(`${error?.message}`).not.toContain('sk-ant');
  });

  it('through the command line, on stdout, stderr and the state file', async () => {
    const fake = platforms();
    fake.failOnce('vercel SITE_URL', echo);
    const result = scripted(fake);
    const printed: string[] = [];
    const code = await main(['secrets', '--yes'], { steps: STEPS, actions: [], tty: false, log: (l) => void printed.push(l), error: (l) => void printed.push(l), context: () => result.ctx });
    expect(code).toBe(1);
    expect(`${printed.join('\n')}\n${result.output()}`).not.toContain('SENTINEL');
    assertNoLeak(fake, result);
  });

  it.each([
    [['secrets', 'SENTINELpositional'], 'a positional argument'],
    [['secrets', '--replace', 'VERCEL_TOKEN', 'SENTINELafter-a-name'], 'an argument after a name'],
    [['secrets', '--yes', '--token', 'SENTINELafter-a-flag'], 'a flag that does not exist'],
    [['secrets', '--SENTINELflag'], 'a value typed as a flag'],
    [['--token', 'SENTINELwithout-a-step'], 'flags without a step'],
    [['SENTINELas-a-step'], 'a value as the step'],
  ])('a secret typed on the command line is not repeated: %j (%s)', async (args) => {
    const printed: string[] = [];
    const code = await main(args, { steps: STEPS, actions: [], tty: true, log: (l) => void printed.push(l), error: (l) => void printed.push(l), context: () => { throw new Error('no context expected'); } });
    expect(code).toBe(2);
    expect(printed.join('\n')).not.toContain('SENTINEL');
  });
});

describe('secrets step: detect', () => {
  it('is todo before the first run, without asking any platform', async () => {
    const fake = platforms(EXISTING);
    expect(await secretsStep.detect(on(fake).ctx)).toBe('todo');
    expect(fake.calls).toEqual([]);
  });

  it('is done after a run, and partial once the site address or a project changes, or a name goes missing', async () => {
    const fake = platforms();
    const result = scripted(fake);
    await secretsStep.run(result.ctx, { yes: true });
    expect(await secretsStep.detect(result.ctx)).toBe('done');
    for (const change of [{ siteUrl: 'https://www.example.com' }, { supabase: { ref: 'newref', name: 'n', orgId: 'o1' } }, { vercel: { ...PROJECT, projectId: 'prj_new' } }, { github: { repo: 'me/other' } }]) {
      writeState(result.ctx.root, change);
      expect(await secretsStep.detect(result.ctx)).toBe('partial');
      writeState(result.ctx.root, SAVED);
    }
    for (const remove of [() => fake.state.github.delete('VERCEL_TOKEN'), () => fake.state.vercel.delete('SITE_URL'), () => fake.functionsOf(REF).delete('IP_HASH_SALT')]) {
      await secretsStep.run(scripted(fake, { root: result.ctx.root }).ctx, { yes: true });
      remove();
      expect(await secretsStep.detect(result.ctx)).toBe('partial');
    }
  });
});

describe('secrets step: the repo is the one you were shown (F1)', () => {
  it('stops when the saved repo now leads to another one, naming both, before any question or write', async () => {
    const fake = platforms({ ...EXISTING, renamedTo: 'someone/else' });
    const result = on(fake);
    const error = await run(result);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(/me\/site now leads to someone\/else.*npm run portfolio -- github/s);
    expect(fake.writes).toEqual([]);
    expect(result.asked).toEqual([]);
    assertNoLeak(fake, result, error);
  });

  it('takes the same repo in other capitals', async () => {
    const fake = platforms({ renamedTo: 'ME/Site' });
    await secretsStep.run(scripted(fake).ctx, { yes: true });
    expect(fake.state.github.get('VERCEL_TOKEN')).toBe(SENT.vercel);
  });
});

describe('secrets step: a replacement that did not happen is not forgotten (F2)', () => {
  const OLD = { ANTHROPIC_API_KEY: 'old-provider', VERCEL_TOKEN: 'old-VERCEL_TOKEN', IP_HASH_SALT: 'old-salt-0123456789' };
  type Name = keyof typeof OLD;
  const valueOf = (fake: Fake, name: Name) => (name === 'VERCEL_TOKEN' ? fake.state.github.get(name) : fake.functionsOf(REF).get(name));
  const notReplaced = (name: string) => `${name} was NOT replaced: run again with --replace ${name} (or pick Replace); otherwise the old value is kept.`;

  /** Everything set and recorded as done, then a `--replace` that fails at `failing`. */
  async function failedRotation(name: Name, failing: string) {
    const fake = platforms(EXISTING);
    const first = scripted(fake);
    await secretsStep.run(first.ctx, { yes: true });
    fake.failOnce(failing);
    const error = await run(scripted(fake, { root: first.ctx.root, state: {} }), { yes: true, replace: name });
    return { fake, root: first.ctx.root, error };
  }
  const again = (fake: Fake, root: string, flags: Record<string, string | boolean>, options: Parameters<typeof on>[1] = {}) => {
    const result = scripted(fake, { root, state: {}, ...options });
    return { result, error: run(result, flags) };
  };

  it.each([
    ['ANTHROPIC_API_KEY', 'function ANTHROPIC_API_KEY'],
    ['ANTHROPIC_API_KEY', 'github secret SUPABASE_URL'],
    ['VERCEL_TOKEN', 'github secret VERCEL_TOKEN'],
    ['VERCEL_TOKEN', 'github secret SUPABASE_PROJECT_REF'],
    ['IP_HASH_SALT', 'function IP_HASH_SALT'],
    ['IP_HASH_SALT', 'vercel SUPABASE_URL'],
  ] as const)('a failed --replace of %s (at %s) is named, and a plain re-run does not report done', async (name, failing) => {
    const { fake, root, error } = await failedRotation(name, failing);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toContain(notReplaced(name));
    expect(readState(root).secrets?.replacing).toEqual([name]);

    // without the flag the old value stays, everything else is written, and the step does not finish
    const plain = again(fake, root, { yes: true });
    const unfinished = await plain.error;
    expect(unfinished).toBeInstanceOf(IncompleteError);
    expect(unfinished?.message).toContain(notReplaced(name));
    expect(valueOf(fake, name)).toBe(OLD[name]);
    expect(fake.state.variables.get('SITE_URL')).toBe(SITE);
    expect(await secretsStep.detect(plain.result.ctx)).toBe('partial');
    assertNoLeak(fake, plain.result, unfinished);

    const flagged = again(fake, root, { yes: true, replace: name });
    expect(await flagged.error).toBeUndefined();
    expect(valueOf(fake, name)).not.toBe(OLD[name]);
    expect(readState(root).secrets?.replacing).toBeUndefined();
    expect(await secretsStep.detect(flagged.result.ctx)).toBe('done');
  });

  it('a person picking Keep settles it, after being told', async () => {
    const { fake, root } = await failedRotation('VERCEL_TOKEN', 'github secret VERCEL_TOKEN');
    const result = on(fake, { root, state: {}, answers: [SENT.access, 'keep', 'keep', 'keep', 'keep', 'keep', true] });
    await secretsStep.run(result.ctx, {});
    expect(result.asked.find((a) => a.message.startsWith('An earlier replacement of VERCEL_TOKEN did not finish'))).toBeDefined();
    expect(valueOf(fake, 'VERCEL_TOKEN')).toBe(OLD.VERCEL_TOKEN);
    expect(readState(root).secrets?.replacing).toBeUndefined();
    expect(await secretsStep.detect(result.ctx)).toBe('done');
  });

  it('a replacement picked in the guided setup is remembered the same way', async () => {
    const fake = platforms(EXISTING);
    const result = on(fake, { answers: [SENT.access, 'keep', 'keep', 'keep', 'replace', SENT.provider, 'keep', true] });
    fake.failOnce('function ANTHROPIC_API_KEY');
    const error = await run(result);
    expect(error?.message).toContain(notReplaced('ANTHROPIC_API_KEY'));
    expect(readState(result.ctx.root).secrets?.replacing).toEqual(['ANTHROPIC_API_KEY']);
  });

  // Settings, "rotate a secret": a Keep offered first would settle, and so drop, the rotation that was just asked for
  it.each([
    ['VERCEL_TOKEN', [SENT.access, 'keep', SENT.vercel, 'keep', 'keep', 'keep', true]],
    ['SUPABASE_DB_PASSWORD', [SENT.access, 'keep', 'keep', SENT.password, 'keep', 'keep', true]],
  ])('in the guided setup, --replace %s goes straight to the new value and asks about the others', async (name, answers) => {
    const fake = platforms(EXISTING);
    const result = on(fake, { answers: [...answers] });
    await secretsStep.run(result.ctx, { replace: name });
    expect(fake.state.github.get(name)).toBe(name === 'VERCEL_TOKEN' ? SENT.vercel : SENT.password);
    expect(result.asked.filter((a) => a.kind === 'select').map((a) => a.message).join('\n')).not.toContain(`${name} is set`);
    expect(result.asked.filter((a) => a.kind === 'select')).toHaveLength(4);
    expect(readState(result.ctx.root).secrets?.replacing).toBeUndefined();
  });

  it('a secret that was missing is not called a replacement', async () => {
    const fake = platforms();
    const result = scripted(fake);
    fake.failOnce('function ANTHROPIC_API_KEY');
    const error = await run(result, { yes: true, replace: 'ANTHROPIC_API_KEY' });
    expect(error?.message).not.toContain('NOT replaced');
    expect(readState(result.ctx.root).secrets?.replacing).toBeUndefined();
  });
});

describe('secrets step: a private repo (F3)', () => {
  const PLAN = /private repo has no environments, environment secrets or environment variables.*GitHub Pro or Team.*public/s;

  it('says so before the first paste', async () => {
    const fake = platforms({ ...EXISTING, visibility: 'PRIVATE' });
    const result = on(fake, { answers: [SENT.access, 'keep', 'keep', 'keep', 'keep', 'keep', true] });
    let before = '';
    const paste = result.ctx.ui.password;
    result.ctx.ui.password = async (message) => {
      before ||= result.output();
      return paste(message);
    };
    await secretsStep.run(result.ctx, {});
    expect(before).toMatch(PLAN);
    expect(before).toContain(`${REPO} is private`);
  });

  it('says nothing of the kind about a public repo', async () => {
    const fake = platforms();
    const result = scripted(fake);
    await secretsStep.run(result.ctx, { yes: true });
    expect(result.output()).not.toMatch(/GitHub Pro/);
  });

  it('stops before any paste when the environment cannot be created', async () => {
    const fake = platforms({ visibility: 'PRIVATE' });
    fake.failOnce('github environment', 'HTTP 422: Failed to create the environment');
    const result = on(fake, { answers: [true] });
    const error = await run(result);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(/Could not create the GitHub environment production of me\/site.*HTTP 422/s);
    expect(error?.message).toMatch(PLAN);
    expect(result.asked.map((a) => a.kind)).toEqual(['confirm']);
    expect(fake.writes).toEqual([]);
  });

  it('stops before any paste when the environment is there but its secrets cannot be listed', async () => {
    const fake = platforms({ ...EXISTING, visibility: 'PRIVATE', secretListFails: 'HTTP 403: Upgrade your plan' });
    const result = on(fake);
    const error = await run(result);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(/HTTP 403/);
    expect(error?.message).toMatch(PLAN);
    expect(result.asked).toEqual([]);
    expect(fake.writes).toEqual([]);
  });

  it('a public repo that refuses the environment is told about admin rights, not plans', async () => {
    const fake = platforms();
    fake.failOnce('github environment', 'HTTP 403: Forbidden');
    const error = await run(scripted(fake), { yes: true });
    expect(error?.message).toMatch(/admin rights/);
    expect(error?.message).not.toMatch(/GitHub Pro/);
  });

  it('saying no to the environment creates nothing and asks for no paste', async () => {
    const fake = platforms();
    const result = on(fake, { answers: [false] });
    expect(await run(result)).toBeInstanceOf(IncompleteError);
    expect(fake.writes).toEqual([]);
    expect(result.asked.map((a) => a.kind)).toEqual(['confirm']);
  });
});

describe('secrets step: which project a kept secret is for (F5)', () => {
  const OTHER_PROJECT = { repo: REPO, ref: 'oldref' };
  const KEEP_ALL = [SENT.access, 'keep', 'keep', 'keep', 'keep', 'keep', true];

  it('without a terminal, a password nobody vouched for stays unrecorded and is called unverified', async () => {
    const fake = platforms(EXISTING);
    const result = scripted(fake);
    await secretsStep.run(result.ctx, { yes: true });
    expect(readState(result.ctx.root).secrets?.dbPasswordFor).toBeUndefined();
    expect(result.output()).toMatch(/SUPABASE_DB_PASSWORD.*kept without being verified/);
    // so a later run still says so
    const later = scripted(fake, { root: result.ctx.root, state: {} });
    await secretsStep.run(later.ctx, { yes: true });
    expect(later.output()).toMatch(/kept without being verified/);
  });

  it('a person picking Keep vouches for it', async () => {
    const fake = platforms(EXISTING);
    const result = on(fake, { answers: [...KEEP_ALL] });
    await secretsStep.run(result.ctx, {});
    expect(readState(result.ctx.root).secrets?.dbPasswordFor).toEqual({ repo: REPO, ref: REF });
    expect(result.output()).not.toMatch(/without being verified/);
    const later = scripted(fake, { root: result.ctx.root, state: {} });
    await secretsStep.run(later.ctx, { yes: true });
    expect(later.output()).not.toMatch(/without being verified/);
  });

  it.each(['oldref', '', REF])('a record about another repo says nothing about this one (%j)', async (ref) => {
    const fake = platforms(EXISTING);
    const record = { repo: 'me/other', ref };
    const result = scripted(fake, { state: { ...SAVED, secrets: { dbPasswordFor: record } } });
    await secretsStep.run(result.ctx, { yes: true });
    expect(result.output()).toMatch(/kept without being verified/);
    expect(readState(result.ctx.root).secrets?.dbPasswordFor).toEqual(record);
  });

  it('the record of this repo is matched whatever its capitals', async () => {
    const fake = platforms(EXISTING);
    const error = await run(scripted(fake, { state: { ...SAVED, secrets: { dbPasswordFor: { repo: 'Me/Site', ref: 'oldref' } } } }), { yes: true });
    expect(error?.message).toContain('--replace SUPABASE_DB_PASSWORD');
  });

  const TOKENS: Partial<State> = {
    ...SAVED,
    secrets: { accessTokenFor: OTHER_PROJECT, vercelTokenFor: { repo: REPO, orgId: 'team_old', projectId: PROJECT.projectId } },
  };

  it.each(['SUPABASE_ACCESS_TOKEN', 'VERCEL_TOKEN'])('warns when %s is kept after the project or team it was saved for changed', async (name) => {
    const fake = platforms(EXISTING);
    const result = scripted(fake, { state: TOKENS });
    await secretsStep.run(result.ctx, { yes: true });
    expect(result.output()).toMatch(new RegExp(`WARNING: ${name} on GitHub was saved for another`));
    // keeping it without anyone looking settles nothing
    expect(readState(result.ctx.root).secrets).toMatchObject(TOKENS.secrets!);
  });

  it('says it before asking, and a person who picks Keep is not warned again', async () => {
    const fake = platforms(EXISTING);
    const result = on(fake, { state: TOKENS, answers: [...KEEP_ALL] });
    await secretsStep.run(result.ctx, {});
    for (const name of ['SUPABASE_ACCESS_TOKEN', 'VERCEL_TOKEN']) {
      expect(result.asked.some((a) => a.kind === 'select' && a.message.includes(`${name} on GitHub was saved for another`))).toBe(true);
    }
    const later = scripted(fake, { root: result.ctx.root, state: {} });
    await secretsStep.run(later.ctx, { yes: true });
    expect(later.output()).not.toContain('WARNING');
  });

  it.each([
    ['another project of the same team', { repo: REPO, orgId: PROJECT.orgId, projectId: 'prj_old' }, true],
    ['the same project', { repo: REPO, orgId: PROJECT.orgId, projectId: PROJECT.projectId }, false],
    ['another repo', { repo: 'me/other', orgId: 'team_old', projectId: 'prj_old' }, false],
  ])('a Vercel token saved for %s: warns %s', async (_what, vercelTokenFor, warns) => {
    const fake = platforms(EXISTING);
    const result = scripted(fake, { state: { ...SAVED, secrets: { vercelTokenFor } } });
    await secretsStep.run(result.ctx, { yes: true });
    expect(result.output().includes('WARNING: VERCEL_TOKEN')).toBe(warns);
  });
});

describe('secrets step: a list it cannot read is not an empty one (F7)', () => {
  it('stops instead of replacing the provider key and the salt', async () => {
    const fake = platforms({ ...EXISTING, functionList: [{ NAME: 'ANTHROPIC_API_KEY' }, { NAME: 'IP_HASH_SALT' }] });
    const result = scripted(fake);
    const error = await run(result, { yes: true });
    expect(error?.message).toMatch(/unexpected secrets list/);
    expect(fake.writes).toEqual([]);
    expect(fake.functionsOf(REF).get('ANTHROPIC_API_KEY')).toBe('old-provider');
    expect(fake.functionsOf(REF).get('IP_HASH_SALT')).toBe('old-salt-0123456789');
  });
});

describe('secrets step: a replacement is remembered when the run stops before the summary (F2)', () => {
  const notReplaced = (name: string) => `${name} was NOT replaced: run again with --replace ${name} (or pick Replace); otherwise the old value is kept.`;

  /** Everything set, and a finished run on record. `options` can be changed afterwards: the fakes read it at each call. */
  async function finished() {
    const options: PlatformOptions = { ...EXISTING };
    const fake = platforms(options);
    const first = scripted(fake);
    await secretsStep.run(first.ctx, { yes: true });
    expect(await secretsStep.detect(first.ctx)).toBe('done');
    return { fake, options, root: first.ctx.root, written: fake.writes.length };
  }

  /** The replacement stays outstanding: not done, and a plain re-run keeps the old value and says so. */
  async function expectOutstanding(fake: Fake, root: string, name: string) {
    const plain = scripted(fake, { root, state: {} });
    expect(await secretsStep.detect(plain.ctx)).toBe('partial');
    const error = await run(plain, { yes: true });
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toContain(notReplaced(name));
    expect(await secretsStep.detect(plain.ctx)).toBe('partial');
  }

  type Early = { env?: Record<string, string>; flags?: Record<string, string | boolean>; state?: Partial<State>; broken?(fake: Fake, options: PlatformOptions): void; repaired?(fake: Fake, options: PlatformOptions): void };
  const early: Array<[string, Early]> = [
    ['its variable is not set', { env: { SUPABASE_ACCESS_TOKEN: SENT.access } }],
    ['--yes is missing', { flags: { replace: 'VERCEL_TOKEN' } }],
    ['the access token is refused', { broken: (fake) => void (fake.api.token = 'another'), repaired: (fake) => void (fake.api.token = undefined) }],
    ['the Vercel CLI is gone', { broken: (_f, o) => void (o.vercelInstalled = false), repaired: (_f, o) => void delete o.vercelInstalled }],
    ['the repo was renamed', { broken: (_f, o) => void (o.renamedTo = 'someone/else'), repaired: (_f, o) => void delete o.renamedTo }],
    ['a list cannot be read', { broken: (_f, o) => void (o.functionList = [{ NAME: 'X' }]), repaired: (_f, o) => void delete o.functionList }],
    ['an earlier step is missing', { state: { siteUrl: undefined as unknown as string } }],
  ];

  it.each(early)('when %s', async (_why, how) => {
    const { fake, options, root, written } = await finished();
    how.broken?.(fake, options);
    const failing = scripted(fake, { root, state: how.state ?? {}, ...(how.env && { env: how.env }) });
    const error = await run(failing, how.flags ?? { yes: true, replace: 'VERCEL_TOKEN' });
    expect(error).toBeDefined();
    expect(fake.writes).toHaveLength(written);
    expect(readState(root).secrets?.replacing).toEqual(['VERCEL_TOKEN']);
    assertNoLeak(fake, failing, error);

    how.repaired?.(fake, options);
    writeState(root, { siteUrl: SITE });
    await expectOutstanding(fake, root, 'VERCEL_TOKEN');
    expect(fake.state.github.get('VERCEL_TOKEN')).toBe('old-VERCEL_TOKEN');

    const flagged = scripted(fake, { root, state: {} });
    await secretsStep.run(flagged.ctx, { yes: true, replace: 'VERCEL_TOKEN' });
    expect(fake.state.github.get('VERCEL_TOKEN')).toBe(SENT.vercel);
    expect(await secretsStep.detect(flagged.ctx)).toBe('done');
  });

  // secrets set before this clone ran the step: there is no record yet, and the old value is just as easy to keep
  it('also with no earlier run on record', async () => {
    const fake = platforms(EXISTING);
    const failing = scripted(fake, { env: { SUPABASE_ACCESS_TOKEN: SENT.access } });
    expect(await run(failing, { yes: true, replace: 'VERCEL_TOKEN' })).toBeInstanceOf(UsageError);
    await expectOutstanding(fake, failing.ctx.root, 'VERCEL_TOKEN');
  });

  it('adds to what was already outstanding', async () => {
    const { fake, root } = await finished();
    writeState(root, { secrets: { ...readState(root).secrets, replacing: ['IP_HASH_SALT'] } });
    await run(scripted(fake, { root, state: {}, env: { SUPABASE_ACCESS_TOKEN: SENT.access } }), { yes: true, replace: 'VERCEL_TOKEN' });
    expect(readState(root).secrets?.replacing).toEqual(['IP_HASH_SALT', 'VERCEL_TOKEN']);
  });

  // nothing old can be kept under a name no platform lists
  it('forgets a name that turns out not to be set, once the platforms have been read', async () => {
    const fake = platforms({ environment: true });
    const result = scripted(fake, { env: { SUPABASE_ACCESS_TOKEN: SENT.access } });
    expect(await run(result, { yes: true, replace: 'VERCEL_TOKEN' })).toBeInstanceOf(UsageError);
    expect(readState(result.ctx.root).secrets?.replacing).toBeUndefined();
  });

  type Guided = { answers: Array<boolean | string>; cancelAt?: { kind: 'password' | 'select'; starts: string }; handoff?: boolean };
  const guided: Array<[string, string, Guided]> = [
    ['VERCEL_TOKEN', 'cancels at its paste', { answers: [SENT.access, 'keep', 'replace'], cancelAt: { kind: 'password', starts: 'VERCEL_TOKEN:' } }],
    ['VERCEL_TOKEN', 'says no to the summary', { answers: [SENT.access, 'keep', 'replace', SENT.vercel, 'keep', 'keep', 'keep', false] }],
    ['SUPABASE_ACCESS_TOKEN', 'cancels at the next question', { answers: [SENT.access, 'replace'], cancelAt: { kind: 'select', starts: 'VERCEL_TOKEN' } }],
    ['SUPABASE_DB_PASSWORD', 'cancels at its paste', { answers: [SENT.access, 'keep', 'keep', 'replace'], cancelAt: { kind: 'password', starts: 'SUPABASE_DB_PASSWORD:' } }],
    ['ANTHROPIC_API_KEY', 'cancels at its paste', { answers: [SENT.access, 'keep', 'keep', 'keep', 'replace'], cancelAt: { kind: 'password', starts: 'ANTHROPIC_API_KEY:' } }],
    ['IP_HASH_SALT', 'says no to the summary', { answers: [SENT.access, 'keep', 'keep', 'keep', 'keep', 'replace', false] }],
    // the hand-off lives in this process only, so after this nothing else would say the password on GitHub is the wrong one
    ['SUPABASE_DB_PASSWORD', 'cancels after the new project handed its password over', { answers: [SENT.access, 'keep', 'keep'], cancelAt: { kind: 'select', starts: 'ANTHROPIC_API_KEY' }, handoff: true }],
  ];

  /** The prompt of this kind whose message starts like this is cancelled instead of answered. */
  function cancelWhen(result: Result, { kind, starts }: NonNullable<Guided['cancelAt']>) {
    const ui = result.ctx.ui;
    const ask = ui[kind].bind(ui) as (message: string, ...rest: never[]) => Promise<never>;
    Object.assign(ui, { [kind]: async (message: string, ...rest: never[]) => (message.startsWith(starts) ? Promise.reject(new CancelledError()) : ask(message, ...rest)) });
  }

  it.each(guided)('guided: Replace for %s, then the person %s', async (name, _then, how) => {
    const { fake, root, written } = await finished();
    const result = on(fake, { root, state: {}, answers: [...how.answers], ...(how.handoff && { handoff: { dbPassword: { ref: REF, value: 'SENTINELfresh-password' } } }) });
    if (how.cancelAt) cancelWhen(result, how.cancelAt);
    const error = await run(result);
    expect(error).toBeInstanceOf(how.cancelAt ? CancelledError : IncompleteError);
    expect(fake.writes).toHaveLength(written);
    expect(readState(root).secrets?.replacing).toEqual([name]);
    assertNoLeak(fake, result, error);
    await expectOutstanding(fake, root, name);
  });

  // a Keep counts only once the summary is accepted, also when a later Replace is saved at once
  it('guided: a Keep followed by a cancel does not drop what was outstanding', async () => {
    const { fake, root } = await finished();
    writeState(root, { secrets: { ...readState(root).secrets, replacing: ['VERCEL_TOKEN'] } });
    const result = on(fake, { root, state: {}, answers: [SENT.access, 'keep', 'keep', 'keep', 'replace'] });
    cancelWhen(result, { kind: 'password', starts: 'ANTHROPIC_API_KEY:' });
    expect(await run(result)).toBeInstanceOf(CancelledError);
    expect(readState(root).secrets?.replacing).toEqual(['VERCEL_TOKEN', 'ANTHROPIC_API_KEY']);
  });

  it('guided: cancelling before choosing anything records nothing', async () => {
    const { fake, root } = await finished();
    const result = on(fake, { root, state: {}, answers: [SENT.access] });
    cancelWhen(result, { kind: 'select', starts: 'SUPABASE_ACCESS_TOKEN' });
    expect(await run(result)).toBeInstanceOf(CancelledError);
    expect(readState(root).secrets?.replacing).toBeUndefined();
    expect(await secretsStep.detect(result.ctx)).toBe('done');
  });
});

// the old value, which may be the leaked one, is still where the replacement was asked for
describe('secrets step: an unfinished replacement and a switch of project or repo', () => {
  const OTHER = 'otherref';
  const projectB = { supabase: { ref: OTHER, name: 'new db', orgId: 'o1' } };
  const projectA = { supabase: SAVED.supabase! };

  /** Finished on project A and its repo, then a replacement of `name` that stopped before anything was written. */
  async function stopped(name: string) {
    const options: PlatformOptions = { ...EXISTING };
    const fake = platforms(options);
    const first = scripted(fake);
    await secretsStep.run(first.ctx, { yes: true });
    const root = first.ctx.root;
    // without --yes it stops at the summary, before any write
    const error = await run(scripted(fake, { root, state: {} }), { replace: name });
    expect(error).toBeInstanceOf(MissingFlagError);
    return { fake, options, root };
  }

  async function expectStillOutstanding(fake: Fake, root: string, name: string) {
    const back = scripted(fake, { root, state: {} });
    expect(await secretsStep.detect(back.ctx)).toBe('partial');
    expect(readState(root).secrets?.replacing).toContain(name);
    // the password may have been replaced for the other project meanwhile
    expect((await run(back, { yes: true, replace: 'SUPABASE_DB_PASSWORD' }))?.message).toContain(`${name} was NOT replaced`);
  }

  // the old key stays on the function, and main may still run on it: a reminder, in the safe order, that stops nothing
  it('after a change of chat provider, an unfinished replacement of the old key is a reminder that stays until the key is off the function', async () => {
    const { fake, root } = await stopped('ANTHROPIC_API_KEY');
    mkdirSync(join(root, 'content/assistant'), { recursive: true });
    writeFileSync(join(root, 'content/assistant/model.yaml'), 'chat:\n  provider: openai\n');
    const env = { ...ENV, OPENAI_API_KEY: 'sk-SENTINELopenai5555' };
    const NOTICE = /ANTHROPIC_API_KEY.*chat provider has changed.*First push.*deploy finish.*Only then revoke.*delete ANTHROPIC_API_KEY from the function's secrets.*until it is no longer listed/s;
    for (let runs = 0; runs < 2; runs++) {
      const moved = scripted(fake, { root, state: {}, env });
      expect(await secretsStep.detect(moved.ctx)).not.toBe('todo');
      expect(await run(moved, { yes: true })).toBeUndefined();
      const out = moved.output();
      expect(out).toMatch(NOTICE);
      // nothing tells them to pass a flag that would be refused now
      expect(out).not.toContain('--replace ANTHROPIC_API_KEY');
      // the push block is still reached, and the reminder comes after it
      expect(out.indexOf('Your production settings are written')).toBeLessThan(out.indexOf('git push origin HEAD:main'));
      expect(out.indexOf('git push origin HEAD:main')).toBeLessThan(out.search(NOTICE));
      expect(fake.functionsOf(REF).get('OPENAI_API_KEY')).toBe(env.OPENAI_API_KEY);
      expect(fake.functionsOf(REF).get('ANTHROPIC_API_KEY')).toBe('old-provider');
      expect(readState(root).secrets?.replacing).toEqual(['ANTHROPIC_API_KEY']);
      expect(await secretsStep.detect(moved.ctx)).toBe('done');
      assertNoLeak(fake, moved);
    }

    // off the function, the record goes and nothing more is said
    fake.functionsOf(REF).delete('ANTHROPIC_API_KEY');
    const after = scripted(fake, { root, state: {}, env });
    expect(await run(after, { yes: true })).toBeUndefined();
    expect(after.output()).not.toMatch(/chat provider has changed/);
    expect(readState(root).secrets?.replacing).toBeUndefined();
    expect(await secretsStep.detect(after.ctx)).toBe('done');
  });

  it('back on the provider whose key was to be replaced, that replacement blocks again', async () => {
    const { fake, root } = await stopped('ANTHROPIC_API_KEY');
    const model = join(root, 'content/assistant/model.yaml');
    mkdirSync(join(root, 'content/assistant'), { recursive: true });
    writeFileSync(model, 'chat:\n  provider: openai\n');
    await secretsStep.run(scripted(fake, { root, state: {}, env: { ...ENV, OPENAI_API_KEY: 'sk-SENTINELopenai5555' } }).ctx, { yes: true });
    writeFileSync(model, 'chat:\n  provider: anthropic\n');
    const back = scripted(fake, { root, state: {} });
    expect(await secretsStep.detect(back.ctx)).toBe('partial');
    expect((await run(back, { yes: true }))?.message).toContain('ANTHROPIC_API_KEY was NOT replaced: run again with --replace ANTHROPIC_API_KEY');
  });

  it.each(['ANTHROPIC_API_KEY', 'IP_HASH_SALT'])('a run on another Supabase project that stops does not drop %s: back on the first, it is not done', async (name) => {
    const { fake, root } = await stopped(name);
    writeState(root, projectB);
    // the new project's function lists nothing, and the run stops at the database password
    expect(await run(scripted(fake, { root, state: {}, env: { SUPABASE_ACCESS_TOKEN: SENT.access } }), { yes: true })).toBeInstanceOf(UsageError);
    writeState(root, projectA);
    await expectStillOutstanding(fake, root, name);
  });

  it('a finished run on another project does not settle it either: it says so, and back on the first it is not done', async () => {
    const { fake, root } = await stopped('ANTHROPIC_API_KEY');
    writeState(root, projectB);
    const onB = scripted(fake, { root, state: {} });
    await secretsStep.run(onB.ctx, { yes: true, replace: 'SUPABASE_DB_PASSWORD' });
    expect(fake.functionsOf(OTHER).get('ANTHROPIC_API_KEY')).toBe(SENT.provider);
    expect(onB.output()).toMatch(/WARNING: .*ANTHROPIC_API_KEY.*abcdefgh.*old value may still be there/);
    // the new project is complete
    expect(await secretsStep.detect(onB.ctx)).toBe('done');
    writeState(root, projectA);
    expect(await secretsStep.detect(onB.ctx)).toBe('partial');
    // set for A again without replacing it: the step must not finish
    await expectStillOutstanding(fake, root, 'ANTHROPIC_API_KEY');
    expect(fake.functionsOf(REF).get('ANTHROPIC_API_KEY')).toBe('old-provider');

    const flagged = scripted(fake, { root, state: {} });
    await secretsStep.run(flagged.ctx, { yes: true, replace: 'ANTHROPIC_API_KEY,SUPABASE_DB_PASSWORD' });
    expect(readState(root).secrets?.replacing).toBeUndefined();
    expect(readState(root).secrets?.replacingAt).toBeUndefined();
    expect(await secretsStep.detect(flagged.ctx)).toBe('done');
  });

  it('asked for on both projects, each one has to be settled', async () => {
    const { fake, root } = await stopped('ANTHROPIC_API_KEY');
    writeState(root, projectB);
    await run(scripted(fake, { root, state: {}, env: { SUPABASE_ACCESS_TOKEN: SENT.access } }), { yes: true, replace: 'ANTHROPIC_API_KEY' });
    await secretsStep.run(scripted(fake, { root, state: {} }).ctx, { yes: true, replace: 'ANTHROPIC_API_KEY,SUPABASE_DB_PASSWORD' });
    writeState(root, projectA);
    await expectStillOutstanding(fake, root, 'ANTHROPIC_API_KEY');
  });

  it('a run on another repo that lists no such secret does not drop it', async () => {
    const { fake, options, root } = await stopped('VERCEL_TOKEN');
    const old = new Map(fake.state.github);
    writeState(root, { github: { repo: 'me/other' } });
    options.renamedTo = 'me/other';
    fake.state.github.clear();
    expect(await run(scripted(fake, { root, state: {}, env: { SUPABASE_ACCESS_TOKEN: SENT.access } }), { yes: true })).toBeInstanceOf(UsageError);
    delete options.renamedTo;
    old.forEach((value, name) => fake.state.github.set(name, value));
    writeState(root, { github: { repo: REPO } });
    await expectStillOutstanding(fake, root, 'VERCEL_TOKEN');
    expect(fake.state.github.get('VERCEL_TOKEN')).toBe('old-VERCEL_TOKEN');
  });

  // the same GitHub secret, whichever Supabase project is picked
  it('a GitHub secret stays outstanding after switching only the Supabase project', async () => {
    const { fake, root } = await stopped('VERCEL_TOKEN');
    writeState(root, projectB);
    const error = await run(scripted(fake, { root, state: {} }), { yes: true, replace: 'SUPABASE_DB_PASSWORD' });
    expect(error?.message).toContain('VERCEL_TOKEN was NOT replaced');
    expect(fake.state.github.get('VERCEL_TOKEN')).toBe('old-VERCEL_TOKEN');
  });
});

describe('secrets step: an unfinished address switch', () => {
  const switching = { repo: REPO, ref: REF, projectId: PROJECT.projectId, siteUrl: SITE };

  it('is settled by a finished run, which writes every address again', async () => {
    const fake = platforms(EXISTING);
    const result = scripted(fake, { state: { ...SAVED, secrets: { switching } } });
    await secretsStep.run(result.ctx, { yes: true });
    expect(readState(result.ctx.root).secrets?.switching).toBeUndefined();
    expect(readState(result.ctx.root).secrets?.setFor).toEqual(switching);
  });

  it('is dropped as soon as a run starts writing, so it cannot vouch for a half-written setup', async () => {
    const fake = platforms(EXISTING);
    const result = scripted(fake, { state: { ...SAVED, secrets: { switching } } });
    fake.failOnce('vercel SUPABASE_URL');
    await run(result, { yes: true });
    expect(readState(result.ctx.root).secrets?.switching).toBeUndefined();
    expect(readState(result.ctx.root).secrets?.setFor).toBeUndefined();
  });
});
