// Deploy ships GitHub's main: every path that starts it checks main against the clone first. Real git, a local bare repo as GitHub.
import { cpSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { FakeCorpusDb } from '@portfolio/corpus-tools/fake-db';
import { gitSandbox, removeSandboxes } from '@portfolio/platform-tools/git-sandbox';
import { workspaceRoot } from '@portfolio/platform-tools/run';
import { writeState } from '@portfolio/platform-tools/state';
import { parseModelConfig } from '@portfolio/content-tools/model';
import { afterEach, describe, expect, it } from 'vitest';
import { IncompleteError } from './step';
import { deployStep } from './steps/deploy';
import { domainAction } from './steps/domain';
import { providerStep } from './steps/provider';
import { releaseStep, rollbackAction } from './steps/release';
import { secretsStep } from './steps/secrets';
import { checkAction } from './steps/status';
import { liveCorpus, onPlatforms, SAVED, type OnOptions } from './testLive';
import { PROJECT, REF, REPO, SITE, platforms } from './testPlatforms';
import { fakeContext, fakeFetch, FIXTURE_LIST, MODEL_YAML, removeTempRoots } from './testkit';
import { runWizard } from './wizard';

afterEach(() => {
  removeTempRoots();
  removeSandboxes();
});

const MODEL = 'content/assistant/model.yaml';
const PROMPT = 'content/assistant/system-prompt.md';
const OPENAI = MODEL_YAML.replace(/^(chat:\n {2}provider: )anthropic/m, '$1openai').replace('claude-sonnet-5-5', 'gpt-test');
const PUSHED = /Yes checks again/;
const START = /Start the Deploy workflow/;
const SET_UP = { ...SAVED, secrets: { setFor: { repo: REPO, ref: REF, projectId: PROJECT.projectId, siteUrl: SITE } } };

const sandbox = () => gitSandbox(REPO, { [MODEL]: MODEL_YAML, [PROMPT]: 'prompt\n' });
type Sandbox = Awaited<ReturnType<typeof sandbox>>;

async function fork(options: OnOptions = {}) {
  const repo = await sandbox();
  const result = await onPlatforms({ root: repo.root, git: repo.git, ...options });
  return { ...result, repo };
}
type Fork = Awaited<ReturnType<typeof fork>>;

const failure = (promise: Promise<unknown>) => promise.then(() => undefined, (e: unknown) => e as Error);
const deploy = (result: Fork, flags = {}) => failure(deployStep.run(result.ctx, flags));
const dispatched = (result: Fork) => result.fake.writes.includes('dispatch deploy.yml');

/** Each question that matches is answered by `act`, as a person who first does something in another terminal. */
function when(result: { ctx: Fork['ctx'] }, question: RegExp, act: () => Promise<boolean>) {
  const confirm = result.ctx.ui.confirm;
  const seen: string[] = [];
  result.ctx.ui.confirm = async (message, initial) => {
    if (!question.test(message)) return confirm(message, initial);
    seen.push(`${message} [${initial}]`);
    return act();
  };
  return seen;
}

describe('deploy: main has to have this clone’s model.yaml', () => {
  it('a changed provider that was not pushed starts no workflow, and prints what to type', async () => {
    const result = await fork({ interactive: false });
    result.repo.write({ [MODEL]: OPENAI });
    const error = await deploy(result, { yes: true });
    expect(error).toBeInstanceOf(IncompleteError);
    for (const command of ['git add content/assistant/model.yaml', 'git commit -m "chore: choose the chat model"', 'git push origin HEAD:main']) expect(error?.message).toContain(command);
    expect(error?.message).toMatch(/Nothing was deployed/);
    expect(dispatched(result)).toBe(false);
    // nothing was committed or pushed for the user
    expect(await result.repo.run('status', '--porcelain')).toContain(MODEL);
  });

  it('once committed and pushed, it starts', async () => {
    const result = await fork({ interactive: false });
    result.repo.write({ [MODEL]: OPENAI });
    await result.repo.push();
    expect(await deploy(result, { yes: true })).toBeUndefined();
    expect(dispatched(result)).toBe(true);
    expect(result.output()).toContain('Nothing untested found');
  });

  it('at a terminal it waits for the push, then checks again and asks to start', async () => {
    const result = await fork({ answers: [true] });
    result.repo.write({ [MODEL]: OPENAI });
    const asked = when(result, PUSHED, async () => (await result.repo.push(), true));
    expect(await deploy(result)).toBeUndefined();
    expect(asked).toEqual([expect.stringContaining('[false]')]);
    expect(result.output()).toContain('git push origin HEAD:main');
    expect(dispatched(result)).toBe(true);
  });

  it('a yes without the push asks again, and a No starts nothing', async () => {
    const result = await fork({ answers: [true, false] });
    result.repo.write({ [MODEL]: OPENAI });
    const error = await deploy(result);
    expect(result.asked.map((a) => PUSHED.test(a.message))).toEqual([true, true]);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(dispatched(result)).toBe(false);
  });

  it.each([
    ['an uncommitted prompt edit', async (repo: Sandbox) => repo.write({ [PROMPT]: 'another\n' })],
    ['main ahead of the clone', async (repo: Sandbox) => repo.pushElsewhere({ [PROMPT]: 'from elsewhere\n' })],
    ['offline', async (repo: Sandbox) => rmSync(repo.bare, { recursive: true, force: true })],
  ])('%s warns before the question, with no all-clear; --yes goes on', async (_what, change) => {
    const asking = await fork({ answers: [false] });
    await change(asking.repo);
    let before = '';
    when(asking, START, async () => ((before = asking.output()), false));
    expect(await deploy(asking)).toBeInstanceOf(IncompleteError);
    expect(before).toMatch(/warning: .*GitHub's main/);
    expect(dispatched(asking)).toBe(false);

    const unattended = await fork({ interactive: false });
    await change(unattended.repo);
    expect(await deploy(unattended, { yes: true })).toBeUndefined();
    expect(unattended.output()).toMatch(/warning: .*GitHub's main/);
    expect(unattended.output()).not.toContain('Nothing untested found');
    expect(dispatched(unattended)).toBe(true);
  });

  it('offline, gh reads the model.yaml of main: another one starts no workflow, the same one goes on with the warning', async () => {
    const other = await fork({ interactive: false, platform: { mainModel: OPENAI } });
    rmSync(other.repo.bare, { recursive: true, force: true });
    const error = await deploy(other, { yes: true });
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(/model\.yaml here is not the one on GitHub's main[\s\S]*git remote -v[\s\S]*git push origin HEAD:main[\s\S]*Nothing was deployed/);
    expect(dispatched(other)).toBe(false);

    // only the line endings differ
    const same = await fork({ interactive: false, platform: { mainModel: MODEL_YAML.replace(/\n/g, '\r\n') } });
    rmSync(same.repo.bare, { recursive: true, force: true });
    expect(await deploy(same, { yes: true })).toBeUndefined();
    expect(same.output()).toMatch(/warning: .*could not be compared.*gh shows/);
    expect(same.output()).not.toContain('Nothing untested found');
    expect(dispatched(same)).toBe(true);
  });

  it.each([
    ['a changed model.yaml', (repo: Sandbox) => repo.write({ [MODEL]: OPENAI }), /warning: .*model\.yaml.*git push origin HEAD:main/],
    ['an uncommitted prompt', (repo: Sandbox) => repo.write({ [PROMPT]: 'another\n' }), /warning: .*system-prompt\.md/],
    ['no connection', (repo: Sandbox) => rmSync(repo.bare, { recursive: true, force: true }), /warning: .*could not be compared/],
  ])('check before push says so for %s, and gives no all-clear', async (_what, change, warning) => {
    const result = await fork({ interactive: false });
    change(result.repo);
    await checkAction.run(result.ctx, {});
    expect(result.output()).toMatch(warning);
    expect(result.output()).not.toContain('Nothing untested found');
  });
});

describe('the other paths that start Deploy', () => {
  /** A hosted database without tables: the release offers the Deploy that creates them. */
  function empty() {
    const db = new FakeCorpusDb();
    db.activeVersionId = async () => {
      throw new Error("read active version: Could not find the table 'public.corpus_versions' in the schema cache");
    };
    return db;
  }

  /** A clone that a release can be run in. */
  async function releasable(options: OnOptions = {}) {
    const result = await fork({ db: empty(), ...options });
    cpSync(join(workspaceRoot(), 'content'), join(result.ctx.root, 'content'), { recursive: true });
    cpSync(join(workspaceRoot(), 'data/example'), join(result.ctx.root, 'data/personal'), { recursive: true });
    result.repo.write({ [MODEL]: MODEL_YAML, '.gitignore': '.portfolio/\ndata/personal/\n' });
    await result.repo.push();
    return result;
  }

  it('the release that creates the tables starts nothing while model.yaml is not on main', async () => {
    const result = await releasable({ answers: [false] });
    result.repo.write({ [MODEL]: OPENAI });
    const error = await failure(releaseStep.run(result.ctx, {}));
    expect(error).toBeInstanceOf(IncompleteError);
    expect(result.asked.map((a) => PUSHED.test(a.message))).toEqual([true]);
    expect(result.fake.writes).toEqual([]);
  });

  async function domain(options: OnOptions = {}) {
    const result = await fork({ interactive: false, env: { SUPABASE_ACCESS_TOKEN: 'sbp_x' }, state: SET_UP, ...options });
    result.fake.api.token = 'sbp_x';
    return result;
  }
  const move = (result: Fork) => failure(domainAction.run(result.ctx, { domain: 'www.example.com', yes: true }));

  it('a domain switch adds and writes nothing while model.yaml is not on main', async () => {
    const result = await domain();
    result.repo.write({ [MODEL]: OPENAI });
    const error = await move(result);
    expect(error?.message).toMatch(/git push origin HEAD:main[\s\S]*Nothing was changed/);
    expect(result.fake.writes).toEqual([]);
  });

  it('nor switches when model.yaml changes during the wait for the DNS', async () => {
    const result = await domain({ platform: { dnsLooks: 1 }, sleep: async () => result.repo.write({ [MODEL]: OPENAI }) });
    const error = await move(result);
    expect(error?.message).toContain('git push origin HEAD:main');
    // the domain and its redirect are added before the wait; nothing is switched
    expect(result.fake.writes).toEqual(['vercel domain add www.example.com', 'vercel redirect example.com -> www.example.com (308)']);
  });

  it.each([
    ['publish', async (result: Fork) => releaseStep.run(result.ctx, { evals: 'none', yes: true })],
    [
      'a roll back',
      async (result: Fork) => {
        const [old] = result.db.versions.keys();
        const next = await result.db.createDraft('second');
        await result.db.insertDocs(next, await result.db.getDocs(old!));
        await result.db.recordEvalSkip(next, (await result.db.getVersion(next)).content_hash as string);
        await result.db.activate(next);
        await rollbackAction.run(result.ctx, { version: old!, yes: true });
      },
    ],
  ])('%s warns that main differs, since the hook rebuilds the site from it', async (_what, act) => {
    const hooks: unknown[] = [];
    const result = await releasable({ db: await liveCorpus('skipped'), interactive: false, triggerHook: async (url) => void hooks.push(url) });
    // an example.com address is the fictional person, which never reaches a hosted database
    const profile = join(result.ctx.root, 'data/personal/corpus/profile.md');
    result.repo.write({ 'data/personal/corpus/profile.md': readFileSync(profile, 'utf8').replace(/@(?:[a-z0-9-]+\.)*example\.(?:com|net|org)/g, '@forker.dev') });
    result.repo.write({ 'content/assistant/system-prompt.md': `${readFileSync(join(result.ctx.root, PROMPT), 'utf8')}\nMore.\n` });
    await act(result);
    expect(result.output()).toMatch(/warning: .*system-prompt\.md/);
    expect(hooks).toHaveLength(1);
  });
});

// the first run of a fork that picks another provider than the one on main
describe('the first run, choosing openai', () => {
  const SENT = { access: 'sbp_SENTINELaccess', vercel: 'SENTINELvercel', password: 'SENTINELpassword', provider: 'sk-SENTINELopenai' };
  const PASTES = [SENT.access, SENT.vercel, SENT.password, SENT.provider, true];

  async function chosen(answers: Array<boolean | string>) {
    const repo = await sandbox();
    const fake = platforms({ environment: true });
    const list = fakeFetch(() => ({ data: FIXTURE_LIST }));
    const fetch = (async (url: string, init?: RequestInit) => (String(url).startsWith('https://openrouter.ai/') ? list.fetch(url, init) : fake.fetch(url, init))) as typeof globalThis.fetch;
    const db = await liveCorpus('full');
    const result = fakeContext({ root: repo.root, git: repo.git, run: fake.run, fetch, corpusDb: () => db, node: async () => ({ stdout: '', stderr: '', code: 0 }), answers });
    writeState(repo.root, { github: SAVED.github!, supabase: SAVED.supabase!, vercel: PROJECT, siteUrl: SITE });
    await providerStep.run(fakeContext({ root: repo.root, run: fake.run, fetch, corpusDb: () => db, interactive: false }).ctx, { 'chat-provider': 'openai', 'chat-model': 'gpt-test', yes: true });
    /** What main's function asks for when it runs: a deploy without that key answers 503. */
    const missingAtDispatch: string[] = [];
    const push = fake.writes.push.bind(fake.writes);
    let mainModel = MODEL_YAML;
    fake.writes.push = (...names) => {
      if (names.includes('dispatch deploy.yml')) {
        const parsed = parseModelConfig(mainModel);
        const key = parsed.ok && parsed.value.chat.provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY';
        if (!fake.functionsOf(REF).has(key)) missingAtDispatch.push(key);
      }
      return push(...names);
    };
    const pushByHand = async () => {
      // the key has to be there before the push, which deploys by itself once CI passes
      expect(fake.functionsOf(REF).get('OPENAI_API_KEY')).toBe(SENT.provider);
      await repo.push();
      mainModel = await repo.onMain(MODEL);
      return true;
    };
    return { repo, fake, result, missingAtDispatch, pushByHand };
  }

  it('after the secrets it asks for the push, and the deploy that follows has the key main asks for', async () => {
    const run = await chosen([...PASTES, true]);
    const asked = when(run.result, PUSHED, run.pushByHand);
    await runWizard([{ ...secretsStep, detect: async () => 'todo' }, { ...deployStep, detect: async () => 'todo' }], run.result.ctx);
    expect(asked).toHaveLength(1);
    expect(run.result.output().indexOf('Your production settings are written')).toBeLessThan(run.result.output().indexOf('git push origin HEAD:main'));
    expect(run.fake.writes.filter((write) => write === 'dispatch deploy.yml')).toHaveLength(1);
    expect(run.missingAtDispatch).toEqual([]);
  });

  it('left unpushed, the secrets step still finishes, and no deploy that would fail is started', async () => {
    // No at the secrets step, and No again at the deploy
    const run = await chosen([...PASTES, false, false]);
    const error = await failure(runWizard([{ ...secretsStep, detect: async () => 'todo' }, { ...deployStep, detect: async () => 'todo' }], run.result.ctx));
    expect(error).toBeInstanceOf(IncompleteError);
    expect(run.result.asked.filter((a) => PUSHED.test(a.message))).toHaveLength(2);
    expect(run.fake.writes).not.toContain('dispatch deploy.yml');
  });

  const COMMANDS = ['git add content/assistant/model.yaml', 'git commit -m "chore: choose the chat model"', 'git push origin HEAD:main'];
  const ENV = { SUPABASE_ACCESS_TOKEN: SENT.access, VERCEL_TOKEN: SENT.vercel, SUPABASE_DB_PASSWORD: SENT.password, OPENAI_API_KEY: SENT.provider };

  async function secretsEnd(interactive: boolean, change: (repo: Sandbox) => Promise<unknown> | void) {
    const run = await chosen(interactive ? [...PASTES] : []);
    await change(run.repo);
    const snapshot = await run.repo.snapshot();
    await secretsStep.run(interactive ? run.result.ctx : { ...run.result.ctx, interactive: false, env: ENV }, interactive ? {} : { yes: true });
    // nothing was committed or pushed for the user
    expect(await run.repo.snapshot()).toBe(snapshot);
    expect(run.result.asked.filter((a) => PUSHED.test(a.message))).toEqual([]);
    const output = run.result.output();
    return output.slice(output.indexOf('Your production settings are written'));
  }

  it.each([['at a terminal', true], ['with --yes', false]])('%s, a main that cannot be compared is a warning, with what to run before deploying', async (_how, interactive) => {
    const after = await secretsEnd(interactive, (repo) => rmSync(repo.bare, { recursive: true, force: true }));
    expect(after).toMatch(/warning: .*could not be compared/);
    expect(after).toMatch(/before you deploy/i);
    for (const command of COMMANDS) expect(after).toContain(`  ${command}`);
  });

  it.each([['at a terminal', true], ['with --yes', false]])('%s, a main that differs only elsewhere is a warning, with no commands', async (_how, interactive) => {
    const after = await secretsEnd(interactive, async (repo) => {
      await repo.push();
      repo.write({ [PROMPT]: 'another\n' });
    });
    expect(after).toMatch(/warning: .*system-prompt\.md/);
    for (const command of COMMANDS) expect(after).not.toContain(command);
  });

  it('without a terminal the secrets step prints the commands and asks nothing', async () => {
    const run = await chosen([]);
    const ctx = { ...run.result.ctx, interactive: false, env: { SUPABASE_ACCESS_TOKEN: SENT.access, VERCEL_TOKEN: SENT.vercel, SUPABASE_DB_PASSWORD: SENT.password, OPENAI_API_KEY: SENT.provider } };
    await secretsStep.run(ctx, { yes: true });
    expect(run.result.output()).toContain('git push origin HEAD:main');
    expect(run.result.asked).toEqual([]);
  });
});
