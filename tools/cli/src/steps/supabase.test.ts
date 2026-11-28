import { CliError, CliTimeoutError, type Runner } from '@portfolio/platform-tools/run';
import { readState, writeState, type State } from '@portfolio/platform-tools/state';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { IncompleteError, MissingFlagError, UsageError, type Flags, type Step } from '../step';
import { fakeContext, removeTempRoots, type FakeOptions } from '../testkit';
import { runWizard } from '../wizard';
import { supabaseStep } from './supabase';

afterEach(removeTempRoots);

const SERVICE_KEY = 'sb_secret_SERVICEKEY0123456789';

type Row = { ref: string; name: string; organization_id: string; region: string; status?: string };
const row = (ref: string, name: string, over: Partial<Row> = {}): Row => ({ ref, name, organization_id: 'org1', region: 'eu-west-1', status: 'ACTIVE_HEALTHY', ...over });

type AccountOptions = {
  projects?: Row[];
  orgs?: Array<{ id: string; name: string }>;
  /** The status a new project starts with. */
  newStatus?: string;
  /** After this many project lists, every project that is coming up is healthy. */
  healthyAfter?: number;
  /** Failures of the create command: all but `refused` make the project first. `offline`: the next list fails too. */
  createFails?: 'lost' | 'refused' | 'timeout' | 'offline';
};

/** A Supabase account that really changes, so a test can see what any number of runs leaves in it. */
function account(options: AccountOptions = {}) {
  const projects = [...(options.projects ?? [])];
  const orgs = options.orgs ?? [{ id: 'org1', name: 'Acme' }, { id: 'org2', name: 'Other Org' }];
  const calls: Array<{ line: string; args: string[] }> = [];
  const passwords: string[] = [];
  let lists = 0;
  let offline = false;
  let fails = options.createFails;
  const reply = (value: unknown) => ({ stdout: JSON.stringify(value), stderr: '', code: 0 });
  const run: Runner = async (tool, args) => {
    if (tool !== 'supabase') throw new Error(`unexpected tool ${tool}`);
    const words = args.filter((a) => a !== '--output-format' && a !== 'json');
    const line = words.slice(0, 2).join(' ');
    calls.push({ line, args });
    if (line === 'orgs list') return reply(orgs);
    if (line === 'projects list') {
      if (offline) {
        offline = false;
        return { stdout: '', stderr: 'no network', code: 1 };
      }
      lists++;
      if (options.healthyAfter !== undefined && lists > options.healthyAfter) for (const p of projects) if (p.status === 'COMING_UP') p.status = 'ACTIVE_HEALTHY';
      return reply(projects);
    }
    if (line === 'projects create') {
      const flag = (name: string) => args[args.indexOf(name) + 1] ?? '';
      const password = flag('--db-password');
      passwords.push(password);
      const failure = fails;
      fails = undefined;
      if (failure === 'refused') return { stdout: '', stderr: `the free plan limit is reached (password ${password})`, code: 1 };
      const made = row(`ref${projects.length + 1}`, words[2] ?? '', { organization_id: flag('--org-id'), region: flag('--region'), status: options.newStatus ?? 'ACTIVE_HEALTHY' });
      projects.push(made);
      offline = failure === 'offline';
      if (failure === 'lost' || failure === 'offline') return { stdout: '', stderr: 'connection reset', code: 1 };
      if (failure === 'timeout') throw new CliTimeoutError('supabase timed out');
      return reply(made);
    }
    if (line === 'projects api-keys') {
      const ref = args.find((a) => a.startsWith('--remote='))?.slice('--remote='.length);
      const project = projects.find((p) => p.ref === ref);
      if (project?.status !== undefined && project.status !== 'ACTIVE_HEALTHY') return { stdout: '', stderr: 'project is not ready', code: 1 };
      return reply([{ name: 'default', type: 'secret', api_key: SERVICE_KEY }]);
    }
    throw new Error(`unexpected supabase ${args.join(' ')}`);
  };
  const count = (line: string) => calls.filter((c) => c.line === line).length;
  return { run, calls, projects, passwords, created: () => count('projects create') };
}

type Account = ReturnType<typeof account>;
const on = (fake: Account, options: FakeOptions = {}) => fakeContext({ ...options, run: fake.run });
const stateText = (root: string) => readFileSync(join(root, '.portfolio/state.json'), 'utf8');
const CREATE = { create: true, org: 'org1', name: 'site', region: 'eu-west-1', yes: true };
/** The answers of an interactive creation: org, name, region, how to make the password, the confirm, showing it. */
const interactiveCreate = (show = false) => ['+create', 'org1', 'site', 'eu-west-1', 'generate', true, show];

describe('supabase step: picking', () => {
  it('picking an existing project writes state and creates nothing', async () => {
    const fake = account({ projects: [row('abc', 'mine'), row('def', 'other', { organization_id: 'org2' })] });
    const { ctx, asked } = on(fake, { answers: ['abc'] });
    await supabaseStep.run(ctx, {});
    expect(readState(ctx.root).supabase).toEqual({ ref: 'abc', name: 'mine', orgId: 'org1' });
    expect(asked[0]?.values).toEqual(['abc', 'def', '+create']);
    expect(fake.created()).toBe(0);
    expect(ctx.handoff.dbPassword).toBeUndefined();
  });

  it.each(['abc', 'MINE'])('--project %s picks it without a prompt', async (wanted) => {
    const fake = account({ projects: [row('abc', 'mine')] });
    const { ctx } = on(fake, { interactive: false });
    await supabaseStep.run(ctx, { project: wanted });
    expect(readState(ctx.root).supabase?.ref).toBe('abc');
    expect(fake.created()).toBe(0);
  });

  it('--project ignores a trailing space', async () => {
    const fake = account({ projects: [row('abc', 'mine')] });
    const { ctx } = on(fake, { interactive: false });
    await supabaseStep.run(ctx, { project: 'mine ' });
    expect(readState(ctx.root).supabase?.ref).toBe('abc');
  });

  it.each([
    ['nothing', /no Supabase project with the name or id you gave/i],
    ['twin', /abc, def/],
  ])('--project %s that does not name one project changes nothing', async (wanted, message) => {
    const fake = account({ projects: [row('abc', 'twin'), row('def', 'twin')] });
    const { ctx } = on(fake, { interactive: false });
    await expect(supabaseStep.run(ctx, { project: wanted })).rejects.toThrow(message);
    expect(readState(ctx.root).supabase).toBeUndefined();
  });

  // a key is made of the characters a name may have: it is taken as the name it was given as, and never shown
  it.each(['sbp_SENTINEL0123456789abcdef0123456789abcdef', 'sk-ant-SENTINEL0123456789abcdef0123456789', 'ghp_SENTINEL0123456789abcdef0123456789', 'sb_secret_' + 'SENTINEL0123456789abcdef0123456'])('a --name with the shape of a key (%s) is used, and masked in everything shown', async (name) => {
    const fake = account({ projects: [row('abc', 'mine')] });
    const { ctx, output } = on(fake, { interactive: false });
    await supabaseStep.run(ctx, { create: true, name, org: 'org1', region: 'eu-west-1', yes: true });
    expect(fake.created()).toBe(1);
    expect(readState(ctx.root).supabase?.name).toBe(name);
    expect(output()).not.toContain('SENTINEL');
    expect(output()).toContain('***');
  });

  it('a failure with such a name masks it in the error too, and says nothing of an exposed key', async () => {
    const name = 'sbp_SENTINEL0123456789abcdef0123456789abcdef';
    const fake = account({ projects: [row('abc', name)] });
    const { ctx, output } = on(fake, { interactive: false });
    const error = (await supabaseStep.run(ctx, { create: true, name, org: 'org1', region: 'eu-west-1', yes: true }).catch((e: unknown) => e)) as Error;
    expect(error.message).toMatch(/A project called \*\*\* already exists/);
    expect(`${error.message}\n${output()}`).not.toMatch(/SENTINEL|exposed/);
  });

  it.each(['sk-portfolio-website', 'SBP_0123456789abcdef0123456789abcdef0123', 'sk-site'])('%s is a name like any other, and is shown', async (name) => {
    const fake = account({ projects: [row('abc', 'mine')] });
    const { ctx, output } = on(fake, { interactive: false });
    await supabaseStep.run(ctx, { create: true, name, org: 'org1', region: 'eu-west-1', yes: true });
    expect(readState(ctx.root).supabase?.name).toBe(name);
    expect(output()).toContain(name);
  });

  // any of these may be a secret pasted after the wrong flag
  it.each([
    [{ project: 'sbp_SENTINELvalue' }, /no Supabase project/i],
    [{ create: true, name: 'SENTINEL!', org: 'org1', region: 'eu-west-1', yes: true }, /--name cannot be used: letters/],
    [{ create: true, name: 'fine', org: 'org1', region: 'SENTINELregion', yes: true }, /--region is one of eu|--region is one of ap/],
    [{ create: true, name: 'fine', org: 'sbp_SENTINELvalue', region: 'eu-west-1', yes: true }, /no Supabase organization/i],
  ])('the invalid value in %j is not repeated', async (flags, message) => {
    const fake = account({ projects: [row('abc', 'mine')] });
    const { ctx, output } = on(fake, { interactive: false });
    const error = (await supabaseStep.run(ctx, flags).catch((e: unknown) => e)) as Error;
    expect(error.message).toMatch(message);
    expect(`${error.message}\n${output()}`).not.toContain('SENTINEL');
    expect(fake.created()).toBe(0);
  });

  it('without a terminal and with nothing saved, names the flags', async () => {
    const fake = account({ projects: [row('abc', 'mine')] });
    const { ctx } = on(fake, { interactive: false });
    const error = await supabaseStep.run(ctx, { yes: true }).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(MissingFlagError);
    expect((error as Error).message).toMatch(/--project/);
    expect((error as Error).message).toMatch(/--create/);
    expect(fake.created()).toBe(0);
  });

  it.each([
    [{ project: 'abc', create: true }],
    [{ org: 'org1' }],
    [{ name: 'site' }],
    [{ region: 'eu-west-1' }],
    [{ replace: true }],
    [{ ...CREATE, region: 'moon-1' }],
    [{ ...CREATE, name: '--yes' }],
    [{ ...CREATE, name: '' }],
  ])('refuses the flags %j before any call', async (flags) => {
    const fake = account();
    const { ctx } = on(fake, { interactive: false });
    await expect(supabaseStep.run(ctx, flags)).rejects.toThrow(UsageError);
    expect(fake.calls).toEqual([]);
  });

  it('keeps the saved project on a re-run, or replaces it when asked', async () => {
    const fake = account({ projects: [row('abc', 'mine'), row('def', 'other')] });
    const { ctx, asked } = on(fake, { answers: ['keep', 'replace', 'def'] });
    writeState(ctx.root, { supabase: { ref: 'abc', name: 'mine', orgId: 'org1' } });
    await supabaseStep.run(ctx, {});
    expect(readState(ctx.root).supabase?.ref).toBe('abc');
    expect(asked[0]?.values).toEqual(['keep', 'replace']);
    ctx.handoff.dbPassword = { ref: 'abc', value: 'old-password-123' };
    await supabaseStep.run(ctx, {});
    expect(readState(ctx.root).supabase?.ref).toBe('def');
    // a password of another project must never reach the secrets step
    expect(ctx.handoff.dbPassword).toBeUndefined();
    expect(fake.created()).toBe(0);
  });
});

describe('supabase step: creating', () => {
  it('creates after a confirmation that names the org, name, region and that it is real; the default is No', async () => {
    const fake = account();
    const { ctx, asked } = on(fake, { answers: interactiveCreate() });
    await supabaseStep.run(ctx, {});
    const confirm = asked.find((a) => a.kind === 'confirm')!;
    for (const part of ['real Supabase project', '"site"', 'Acme', 'org1', 'eu-west-1', 'Free plan']) expect(confirm.message).toContain(part);
    expect(confirm.initial).toBe(false);
    expect(fake.created()).toBe(1);
    expect(readState(ctx.root).supabase).toEqual({ ref: 'ref1', name: 'site', orgId: 'org1' });
    expect(readState(ctx.root).creating?.supabase).toBeUndefined();
  });

  it('creates nothing and records nothing after a No', async () => {
    const fake = account();
    const { ctx } = on(fake, { answers: ['+create', 'org1', 'site', 'eu-west-1', 'generate', false] });
    await expect(supabaseStep.run(ctx, {})).rejects.toThrow(IncompleteError);
    expect(fake.created()).toBe(0);
    expect(readState(ctx.root)).toEqual({ steps: {} });
  });

  it('without a terminal needs --yes before it creates', async () => {
    const fake = account();
    const { ctx } = on(fake, { interactive: false });
    await expect(supabaseStep.run(ctx, { ...CREATE, yes: false })).rejects.toThrow(/--yes/);
    expect(fake.created()).toBe(0);
  });

  it.each(['org', 'name', 'region'])('without a terminal needs --%s, before any call', async (flag) => {
    const fake = account();
    const { ctx } = on(fake, { interactive: false });
    const flags: Record<string, string | boolean> = { ...CREATE };
    delete flags[flag];
    const error = await supabaseStep.run(ctx, flags).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(MissingFlagError);
    expect((error as Error).message).toContain(`--${flag}`);
    expect(fake.calls).toEqual([]);
  });

  it('--yes prints what it is about to create, and accepts the org by name', async () => {
    const fake = account();
    const { ctx, output } = on(fake, { interactive: false });
    await supabaseStep.run(ctx, { ...CREATE, org: 'acme' });
    expect(output()).toMatch(/real Supabase project "site" in the organization Acme/);
    expect(fake.projects[0]?.organization_id).toBe('org1');
  });

  it('re-run after create does not create a second project', async () => {
    const fake = account();
    const { ctx } = on(fake, { answers: [...interactiveCreate(), 'keep'] });
    await supabaseStep.run(ctx, {});
    expect(await supabaseStep.detect(ctx)).toBe('done');
    await supabaseStep.run(ctx, {});
    // the same command again, and the bare step, without a terminal
    const scripted = { ...ctx, interactive: false };
    await supabaseStep.run(scripted, CREATE);
    await supabaseStep.run(scripted, { ...CREATE, org: 'Acme', name: 'SITE' });
    await supabaseStep.run(scripted, {});
    expect(fake.created()).toBe(1);
    expect(fake.projects).toHaveLength(1);
  });

  it.each([{ name: 'second' }, { org: 'org2' }])('--create for something else than the saved project needs --replace (%j)', async (other) => {
    const fake = account({ projects: [row('abc', 'site')] });
    const { ctx } = on(fake, { interactive: false });
    writeState(ctx.root, { supabase: { ref: 'abc', name: 'site', orgId: 'org1' } });
    await expect(supabaseStep.run(ctx, { ...CREATE, ...other })).rejects.toThrow(/already uses site \(abc\).*--replace/s);
    expect(fake.created()).toBe(0);
    await supabaseStep.run(ctx, { ...CREATE, ...other, replace: true });
    expect(fake.created()).toBe(1);
  });

  it.each([['lost'], ['timeout']] as const)('a reply that is %s after the project was made adopts it, and keeps the password', async (createFails) => {
    const fake = account({ createFails });
    const { ctx } = on(fake, { interactive: false });
    await supabaseStep.run(ctx, CREATE);
    expect(fake.created()).toBe(1);
    expect(readState(ctx.root).supabase?.ref).toBe('ref1');
    expect(ctx.handoff.dbPassword).toEqual({ ref: 'ref1', value: fake.passwords[0] });
  });

  it('a refused creation says why without the password, and records no project', async () => {
    const fake = account({ createFails: 'refused' });
    const { ctx, output } = on(fake, { interactive: false });
    const error = await supabaseStep.run(ctx, CREATE).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(IncompleteError);
    expect((error as Error).message).toContain('free plan limit');
    expect((error as Error).message + output()).not.toContain(fake.passwords[0]);
    expect(readState(ctx.root).supabase).toBeUndefined();
    expect(ctx.handoff.dbPassword).toBeUndefined();
    // the same command tries again
    await supabaseStep.run(ctx, CREATE);
    expect(fake.projects).toHaveLength(1);
  });

  it('says the look-up failed, not that no project shows up, when it could not look', async () => {
    const fake = account({ createFails: 'offline' });
    const { ctx } = on(fake, { interactive: false });
    const error = (await supabaseStep.run(ctx, CREATE).catch((e: unknown) => e)) as Error;
    expect(error.message).toMatch(/could not check whether a project called "site" was created/i);
    expect(error.message).not.toMatch(/shows up/);
  });

  it('says no project shows up when the look-up worked and found none', async () => {
    const fake = account({ createFails: 'refused' });
    const { ctx } = on(fake, { interactive: false });
    const error = (await supabaseStep.run(ctx, CREATE).catch((e: unknown) => e)) as Error;
    expect(error.message).toMatch(/No project called "site" shows up/);
  });

  it.each([
    ['INIT_FAILED', undefined, /failed to start/],
    ['REMOVED', undefined, /removed/],
    ['INIT_FAILED', 'lost', /failed to start/],
  ] as const)('a new %s project (reply: %s) is not recorded', async (newStatus, createFails, message) => {
    const fake = account({ newStatus, ...(createFails && { createFails }) });
    const { ctx } = on(fake, { interactive: false });
    const error = (await supabaseStep.run(ctx, CREATE).catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error.message).toMatch(message);
    expect(error.message).toMatch(/nothing was saved/i);
    expect(readState(ctx.root).supabase).toBeUndefined();
    expect(ctx.handoff.dbPassword).toBeUndefined();
  });

  it('trims a trailing space in --name', async () => {
    const fake = account();
    const { ctx } = on(fake, { interactive: false });
    await supabaseStep.run(ctx, { ...CREATE, name: 'site ' });
    expect(fake.projects[0]?.name).toBe('site');
    expect(readState(ctx.root).supabase?.name).toBe('site');
    // the same command again is a retry
    await supabaseStep.run(ctx, { ...CREATE, name: 'site ' });
    expect(fake.created()).toBe(1);
  });

  describe('after a run that stopped between creating and recording', () => {
    async function interrupted() {
      const fake = account({ createFails: 'offline' });
      const first = on(fake, { interactive: false });
      await expect(supabaseStep.run(first.ctx, CREATE)).rejects.toThrow(/connection reset.*does not create a second one/s);
      expect(readState(first.ctx.root).supabase).toBeUndefined();
      expect(readState(first.ctx.root).creating?.supabase).toEqual({ orgId: 'org1', name: 'site' });
      return { fake, root: first.ctx.root };
    }

    it('offers the project it started, even before the list', async () => {
      const { fake, root } = await interrupted();
      const { ctx, asked } = on(fake, { root, answers: [true] });
      await supabaseStep.run(ctx, {});
      expect(asked[0]?.message).toMatch(/earlier run.*"site".*with this name exists now.*ref1/s);
      // nothing proves that run made it: a refused creation leaves the same record
      expect(asked[0]?.initial).toBe(false);
      expect(readState(root).supabase?.ref).toBe('ref1');
      expect(readState(root).creating?.supabase).toBeUndefined();
      expect(fake.created()).toBe(1);
    });

    it.each([CREATE, { ...CREATE, name: 'another' }, { ...CREATE, name: 'another', replace: true }, {}])(
      'without a terminal it stops and names --project (%j)',
      async (flags) => {
        const { fake, root } = await interrupted();
        const { ctx } = on(fake, { root, interactive: false });
        const error = await supabaseStep.run(ctx, flags).catch((e: unknown) => e as Error);
        expect((error as Error).message).toContain('--project ref1');
        // it may hold someone's data, so deleting it is never the advice
        expect((error as Error).message).not.toMatch(/delete/i);
        expect(fake.created()).toBe(1);
      },
    );

    it('--project settles it', async () => {
      const { fake, root } = await interrupted();
      await supabaseStep.run(on(fake, { root, interactive: false }).ctx, { project: 'ref1' });
      expect(readState(root).creating?.supabase).toBeUndefined();
    });

    it('declining it goes to the list, and the same name is still not created twice', async () => {
      const { fake, root } = await interrupted();
      const { ctx } = on(fake, { root, answers: [false, '+create', 'org1', 'site', 'eu-west-1', false] });
      await expect(supabaseStep.run(ctx, {})).rejects.toThrow(/already exists.*nothing was created/is);
      expect(fake.created()).toBe(1);
    });
  });

  it('after a refused creation, an unrelated project of that name elsewhere is not taken for the unfinished one', async () => {
    const fake = account({ projects: [row('abc', 'site', { organization_id: 'org2' })], createFails: 'refused' });
    const { ctx } = on(fake, { interactive: false });
    await expect(supabaseStep.run(ctx, CREATE)).rejects.toThrow('free plan limit');
    const error = await supabaseStep.run(ctx, {}).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(MissingFlagError);
    await supabaseStep.run(ctx, CREATE);
    expect(fake.created()).toBe(2);
    expect(readState(ctx.root).supabase?.ref).toBe('ref2');
  });

  it('a project of that name is offered instead of creating another, with no state at all', async () => {
    const fake = account({ projects: [row('abc', 'Site')] });
    const { ctx, asked } = on(fake, { answers: ['+create', 'org1', 'site', 'eu-west-1', true] });
    await supabaseStep.run(ctx, {});
    expect(asked.at(-1)?.message).toMatch(/already exists \(ref abc\)/);
    expect(asked.at(-1)?.initial).toBe(false);
    expect(readState(ctx.root).supabase?.ref).toBe('abc');
    expect(fake.created()).toBe(0);
  });

  it('without a terminal a same-named project stops the creation and names --project', async () => {
    const fake = account({ projects: [row('abc', 'site')] });
    await expect(supabaseStep.run(on(fake, { interactive: false }).ctx, CREATE)).rejects.toThrow(/--project abc/);
    expect(fake.created()).toBe(0);
  });

  it('the same name in another organization is not a clash', async () => {
    const fake = account({ projects: [row('abc', 'site', { organization_id: 'org2' })] });
    await supabaseStep.run(on(fake, { interactive: false }).ctx, CREATE);
    expect(fake.created()).toBe(1);
  });

  // `projects list` and `orgs list` may name an organization differently: then it cannot be ruled out
  it('a same-named project whose organization id matches none listed counts as a clash', async () => {
    const fake = account({ projects: [row('abc', 'site', { organization_id: 'some-slug' })] });
    await expect(supabaseStep.run(on(fake, { interactive: false }).ctx, CREATE)).rejects.toThrow(/--project abc/);
    expect(fake.created()).toBe(0);
  });

  it('looks again after the confirmation, which can take a while', async () => {
    const fake = account();
    const { ctx } = on(fake, { answers: interactiveCreate() });
    const confirm = ctx.ui.confirm;
    ctx.ui.confirm = async (message, initial) => {
      // another terminal creates it while this one waits
      if (fake.projects.length === 0) fake.projects.push(row('abc', 'site'));
      return /Use that one/.test(message) ? false : confirm(message, initial);
    };
    await expect(supabaseStep.run(ctx, {})).rejects.toThrow(/already exists/);
    expect(fake.created()).toBe(0);
  });
});

describe('supabase step: the database password', () => {
  it('without a terminal it takes SUPABASE_DB_PASSWORD from the environment, so a later command can be given the same one', async () => {
    const fake = account();
    const given = 'from-env-password-123';
    const { ctx, output } = on(fake, { interactive: false });
    Object.assign(ctx, { env: { SUPABASE_DB_PASSWORD: given } });
    await supabaseStep.run(ctx, CREATE);
    expect(fake.passwords).toEqual([given]);
    expect(ctx.handoff.dbPassword).toEqual({ ref: 'ref1', value: given });
    expect(output()).not.toContain(given);
    expect(stateText(ctx.root)).not.toContain(given);
    expect(output()).toMatch(/taken from SUPABASE_DB_PASSWORD/);
    expect(output()).not.toMatch(/reset it/);
  });

  it.each(['short', '-starts-with-a-dash-123', 'has spaces in it 123'])('an unusable SUPABASE_DB_PASSWORD (%s) is not used: one is generated as before', async (bad) => {
    const fake = account();
    const { ctx, output } = on(fake, { interactive: false });
    Object.assign(ctx, { env: { SUPABASE_DB_PASSWORD: bad } });
    await supabaseStep.run(ctx, CREATE);
    expect(fake.passwords[0]).toMatch(/^[A-Za-z0-9_][A-Za-z0-9_-]{31}$/);
    expect(output()).toMatch(/reset it/);
  });

  it('is generated, given to the next step in memory, and neither printed nor written', async () => {
    const fake = account();
    const { ctx, output } = on(fake, { interactive: false });
    await supabaseStep.run(ctx, CREATE);
    const [password] = fake.passwords;
    expect(password).toMatch(/^[A-Za-z0-9_][A-Za-z0-9_-]{31}$/);
    expect(ctx.handoff.dbPassword).toEqual({ ref: 'ref1', value: password });
    expect(output()).not.toContain(password);
    expect(stateText(ctx.root)).not.toContain(password);
    expect(output()).toContain('https://supabase.com/dashboard/project/ref1/database/settings');
    expect(output()).not.toContain(SERVICE_KEY);
  });

  it('is different every time and never starts with a dash, which the CLI would read as a flag', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const fake = account();
      await supabaseStep.run(on(fake, { interactive: false }).ctx, CREATE);
      seen.add(fake.passwords[0]!);
    }
    expect(seen.size).toBe(300);
    for (const password of seen) expect(password.startsWith('-')).toBe(false);
  });

  it('at a terminal is shown only after a yes to a question that defaults to No', async () => {
    for (const show of [false, true]) {
      const fake = account();
      const { ctx, output, asked } = on(fake, { answers: interactiveCreate(show) });
      await supabaseStep.run(ctx, {});
      const question = asked.at(-1)!;
      expect(question.message).toMatch(/show.*password/i);
      expect(question.initial).toBe(false);
      expect(output().split(fake.passwords[0]!).length - 1).toBe(show ? 1 : 0);
      expect(stateText(ctx.root)).not.toContain(fake.passwords[0]);
    }
  });

  it('typed: hidden input, asked again until it can be carried, never printed and never offered for showing', async () => {
    const fake = account();
    const typed = 'Typed.pass_word~123';
    const bad = ['short', '-starts-with-a-dash', 'has a space in it', 'has@symbol#in-it', `${'x'.repeat(129)}`];
    const { ctx, output, asked } = on(fake, { answers: ['+create', 'org1', 'site', 'eu-west-1', 'type', ...bad, typed, true] });
    await supabaseStep.run(ctx, {});
    expect(asked.filter((a) => a.kind === 'password')).toHaveLength(bad.length + 1);
    expect(asked.at(-1)?.message).toContain('real Supabase project');
    expect(fake.passwords).toEqual([typed]);
    expect(ctx.handoff.dbPassword).toEqual({ ref: 'ref1', value: typed });
    for (const secret of [typed, ...bad.slice(1, 4)]) expect(output()).not.toContain(secret);
    expect(JSON.stringify(asked)).not.toContain(typed);
    expect(stateText(ctx.root)).not.toContain(typed);
  });

  it('reaches a later step of the same wizard run', async () => {
    const fake = account();
    const { ctx } = on(fake, { answers: interactiveCreate() });
    let received: unknown;
    const next: Step = { id: 'secrets', title: 'Secrets', detect: async () => 'todo', run: async (later) => void (received = later.handoff.dbPassword) };
    await runWizard([supabaseStep, next], ctx);
    expect(received).toEqual({ ref: 'ref1', value: fake.passwords[0] });
  });

  it('is in no argument but the one of `projects create`', async () => {
    const fake = account({ newStatus: 'COMING_UP', healthyAfter: 5 });
    const { ctx } = on(fake, { interactive: false });
    await supabaseStep.run(ctx, CREATE);
    const withPassword = fake.calls.filter((c) => c.args.includes(fake.passwords[0]!)).map((c) => c.line);
    expect(withPassword).toEqual(['projects create']);
  });
});

describe('supabase step: readiness', () => {
  it('waits for a new project to be ready', async () => {
    const waits: number[] = [];
    const fake = account({ newStatus: 'COMING_UP', healthyAfter: 6 });
    const { ctx } = on(fake, { interactive: false, sleep: async (ms) => void waits.push(ms) });
    await supabaseStep.run(ctx, CREATE);
    expect(waits.length).toBeGreaterThan(1);
    expect(await supabaseStep.detect(ctx)).toBe('done');
  });

  it('gives up after 5 minutes with the project saved, and a re-run waits for that one', async () => {
    const waits: number[] = [];
    const fake = account({ newStatus: 'COMING_UP' });
    const { ctx } = on(fake, { interactive: false, sleep: async (ms) => void waits.push(ms) });
    await expect(supabaseStep.run(ctx, CREATE)).rejects.toThrow(/not ready.*creates nothing/is);
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(300_000);
    expect(waits.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(240_000);
    expect(readState(ctx.root).supabase?.ref).toBe('ref1');
    expect(await supabaseStep.detect(ctx)).toBe('partial');
    await expect(supabaseStep.run(ctx, CREATE)).rejects.toThrow(/not ready/);
    fake.projects[0]!.status = 'ACTIVE_HEALTHY';
    await supabaseStep.run(ctx, CREATE);
    expect(fake.created()).toBe(1);
  });

  it('with no status reported, waits until the API keys can be read', async () => {
    const fake = account();
    let tries = 0;
    const run: Runner = async (tool, args, opts) => {
      if (args[1] === 'api-keys' && ++tries < 3) throw new CliError('not yet');
      const result = await fake.run(tool, args, opts);
      if (args[1] !== 'list') return result;
      return { ...result, stdout: result.stdout.replaceAll(',"status":"ACTIVE_HEALTHY"', '') };
    };
    const { ctx } = fakeContext({ run, interactive: false });
    await supabaseStep.run(ctx, CREATE);
    expect(tries).toBe(3);
  });

  it.each([
    ['INACTIVE', /paused.*restore/is],
    ['INIT_FAILED', /failed to start/i],
    ['REMOVED', /removed/i],
  ])('a %s project stops at once', async (status, message) => {
    const waits: number[] = [];
    const fake = account({ projects: [row('abc', 'mine', { status })] });
    const { ctx } = on(fake, { interactive: false, sleep: async (ms) => void waits.push(ms) });
    await expect(supabaseStep.run(ctx, { project: 'abc' })).rejects.toThrow(message);
    expect(waits).toEqual([]);
  });
});

describe('supabase step: picking a project that is not usable', () => {
  const working: State['supabase'] = { ref: 'abc', name: 'mine', orgId: 'org1' };
  const handoff = { ref: 'abc', value: 'old-password-123' };
  const both = (status: string) => account({ projects: [row('abc', 'mine'), row('def', 'dead', { status })] });

  it.each([
    ['INIT_FAILED', /failed to start.*nothing was changed/is],
    ['REMOVED', /removed.*nothing was changed/is],
  ])('a %s one never replaces the saved project or drops its password', async (status, message) => {
    // by flag without a terminal, then picked from the list at one
    const ways: Array<[FakeOptions, Flags]> = [[{ interactive: false }, { project: 'def' }], [{ answers: ['replace', 'def'] }, {}]];
    for (const [options, flags] of ways) {
      const fake = both(status);
      const { ctx } = on(fake, options);
      writeState(ctx.root, { supabase: working });
      ctx.handoff.dbPassword = { ...handoff };
      await expect(supabaseStep.run(ctx, flags)).rejects.toThrow(message);
      expect(readState(ctx.root).supabase).toEqual(working);
      expect(ctx.handoff.dbPassword).toEqual(handoff);
    }
  });

  // restoring it makes it usable, so the choice is kept and the next run carries on with it
  it('a paused one is saved, and the step stays unfinished until it is restored', async () => {
    const fake = both('INACTIVE');
    const { ctx } = on(fake, { interactive: false });
    writeState(ctx.root, { supabase: working });
    await expect(supabaseStep.run(ctx, { project: 'def' })).rejects.toThrow(/paused.*restore/is);
    expect(readState(ctx.root).supabase?.ref).toBe('def');
    fake.projects[1]!.status = 'ACTIVE_HEALTHY';
    await supabaseStep.run(ctx, {});
  });

  it.each(['INIT_FAILED', 'REMOVED'])('a %s project of that name is not offered with --project, which would be refused', async (status) => {
    const fake = account({ projects: [row('dead1', 'site', { status })] });
    const { ctx } = on(fake, { interactive: false });
    const error = (await supabaseStep.run(ctx, CREATE).catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error.message).toMatch(/already exists.*dead1.*(failed to start|removed).*choose another name/is);
    expect(error.message).not.toContain('--project');
    const asking = on(fake, { answers: ['org1', 'site', 'eu-west-1'] });
    await expect(supabaseStep.run(asking.ctx, { create: true })).rejects.toThrow(/already exists/);
    expect(asking.asked.some((a) => a.kind === 'confirm')).toBe(false);
    expect(fake.created()).toBe(0);
  });

  it.each(['INIT_FAILED', 'REMOVED'])('a %s leftover of an unfinished creation does not block creating under another name', async (status) => {
    const fake = account({ createFails: 'offline', newStatus: status });
    const { ctx } = on(fake, { interactive: false });
    await expect(supabaseStep.run(ctx, CREATE)).rejects.toThrow(IncompleteError);
    await expect(supabaseStep.run(ctx, CREATE)).rejects.toThrow(/already exists/);
    expect(fake.created()).toBe(1);
    await expect(supabaseStep.run(ctx, { ...CREATE, name: 'second' })).rejects.toThrow(/failed to start|removed/);
    expect(fake.created()).toBe(2);
  });
});

describe('supabase step: detect', () => {
  it('is todo with nothing saved, and done only for a project the account can see', async () => {
    const fake = account({ projects: [row('abc', 'mine')] });
    const { ctx } = on(fake);
    expect(await supabaseStep.detect(ctx)).toBe('todo');
    writeState(ctx.root, { supabase: { ref: 'abc', name: 'mine', orgId: 'org1' }, steps: { supabase: 'done' } });
    expect(await supabaseStep.detect(ctx)).toBe('done');
  });

  it('does not trust a saved project the account cannot see, and says so', async () => {
    const fake = account();
    const { ctx, output } = on(fake);
    writeState(ctx.root, { supabase: { ref: 'gone', name: 'mine', orgId: 'org1' }, steps: { supabase: 'done' } });
    expect(await supabaseStep.detect(ctx)).toBe('partial');
    expect(output()).toMatch(/mine \(gone\).*not in the account/s);
    expect(output()).toContain('supabase login');
  });

  it('a saved project the account cannot see is not silently replaced by a new one', async () => {
    const fake = account();
    const { ctx } = on(fake, { interactive: false });
    writeState(ctx.root, { supabase: { ref: 'gone', name: 'site', orgId: 'org1' } });
    await expect(supabaseStep.run(ctx, CREATE)).rejects.toThrow(/cannot see.*--replace/s);
    await expect(supabaseStep.run(ctx, {})).rejects.toThrow(/not in the account/);
    expect(fake.created()).toBe(0);
  });
});
