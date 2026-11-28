import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseModelConfig } from '@portfolio/content-tools/model';
import { FakeCorpusDb } from '@portfolio/corpus-tools/fake-db';
import { originCheck } from '@portfolio/platform-tools/shipped';
import { readState, writeState } from '@portfolio/platform-tools/state';
import type { FakeCall } from '@portfolio/platform-tools/fakes';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../cli';
import { MODEL_FILE, withEntries } from '../prices';
import { IncompleteError, MissingFlagError, UsageError, type Flags } from '../step';
import { fakeContext, fakeFetch, FIXTURE_LIST, MODEL_YAML, removeTempRoots, tempRoot, type FakeOptions } from '../testkit';
import { STEPS } from '.';
import { providerStep } from './provider';

afterEach(removeTempRoots);

/** The public list, and each provider's own. `lists: false` fails every request. */
function network(over: Partial<Record<'openrouter' | 'anthropic' | 'openai', unknown>> = {}) {
  return fakeFetch((url) => {
    if (url.startsWith('https://openrouter.ai/')) return over.openrouter ?? { data: FIXTURE_LIST };
    if (url.startsWith('https://api.anthropic.com/')) return over.anthropic ?? { data: [{ id: 'claude-opus-5-5' }, { id: 'claude-sonnet-5-5' }], has_more: false };
    if (url.startsWith('https://api.openai.com/')) return over.openai ?? { data: [{ id: 'gpt-test-pro' }, { id: 'gpt-test' }] };
    throw new Error(`unexpected host: ${url}`);
  });
}

function setup(options: FakeOptions = {}, yaml = MODEL_YAML) {
  const root = options.root ?? tempRoot();
  mkdirSync(join(root, 'content/assistant'), { recursive: true });
  writeFileSync(join(root, MODEL_FILE), yaml);
  const net = network();
  const fake = fakeContext({ fetch: net.fetch, ...options, root });
  const file = () => readFileSync(join(root, MODEL_FILE), 'utf8');
  const config = () => {
    const parsed = parseModelConfig(file());
    if (!parsed.ok) throw new Error(parsed.problems.join('\n'));
    return parsed.value;
  };
  return { ...fake, root, net, file, config, run: (flags: Flags = {}) => providerStep.run(fake.ctx, flags) };
}
const headless = (options: FakeOptions = {}, yaml?: string) => setup({ interactive: false, ...options }, yaml);

const OPENAI_CHAT = { 'chat-provider': 'openai', 'chat-model': 'gpt-test' };

/** The sample file with its chat on OpenRouter. */
const withRouter = (prices: { input: number; output: number; cacheRead: number; cacheWrite: number }) =>
  withEntries(MODEL_YAML, { chat: { provider: 'openrouter', model: 'anthropic/claude-sonnet-5.5', prices } });

describe('the wizard', () => {
  it('runs the provider step after the projects and before the secrets, which need the provider', () => {
    expect(STEPS.map((s) => s.id).slice(5, 8)).toEqual(['vercel', 'provider', 'secrets']);
  });

  it('is done once chosen and while the file is valid', async () => {
    const t = setup();
    expect(await providerStep.detect(t.ctx)).toBe('todo');
    writeState(t.root, { steps: { provider: 'done' } });
    expect(await providerStep.detect(t.ctx)).toBe('done');
    writeFileSync(join(t.root, MODEL_FILE), 'chat: nope\n');
    expect(await providerStep.detect(t.ctx)).toBe('partial');
    expect(t.output()).toContain(MODEL_FILE);
  });

  it('keeping both writes nothing and asks nothing else', async () => {
    const t = setup({ answers: ['keep', 'keep'] });
    await t.run();
    expect(t.file()).toBe(MODEL_YAML);
    expect(t.net.calls).toEqual([]);
    expect(t.asked.map((a) => a.kind)).toEqual(['select', 'select']);
  });
});

describe('flags', () => {
  it('writes the chat with the list price, keeps the judge, and needs --yes', async () => {
    const dry = headless();
    await expect(dry.run(OPENAI_CHAT)).rejects.toThrow(/--yes/);
    expect(dry.file()).toBe(MODEL_YAML);

    const t = headless();
    await t.run({ ...OPENAI_CHAT, yes: true });
    expect(t.config().chat).toEqual({ provider: 'openai', model: 'gpt-test', prices: { input: 3, output: 12, cacheRead: 0.3, cacheWrite: 3.75 } });
    expect(t.config().judge.model).toBe('claude-opus-5-5');
    // nothing was prompted, and only the public list was asked for
    expect(t.asked).toEqual([]);
    expect(t.net.calls.map((c) => [c.url, c.headers])).toEqual([['https://openrouter.ai/api/v1/models', {}]]);
  });

  it('no match without prices exits 2 naming the price flags, even with --yes, and writes nothing', async () => {
    const t = headless();
    const error = await t.run({ 'chat-model': 'claude-brand-new-9-9', yes: true }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(UsageError);
    for (const flag of ['--chat-input', '--chat-output', '--chat-cache-write', '--chat-cache-read']) expect(String(error)).toContain(flag);
    // the default is shown for reference, never taken
    expect(String(error)).toContain('input 4, output 20');
    expect(t.file()).toBe(MODEL_YAML);
  });

  it('names the judge flags for the judge', async () => {
    const t = headless();
    await expect(t.run({ 'judge-model': 'claude-brand-new-9-9', yes: true })).rejects.toThrow(/--judge-input.*--judge-output.*--judge-cache-write/s);
  });

  it('takes any model id with its prices; a left-out cache read counts as input', async () => {
    const t = headless();
    await t.run({ 'chat-model': 'claude-brand-new-9-9', 'chat-input': '6', 'chat-output': '30', 'chat-cache-write': '7.5', yes: true });
    expect(t.config().chat).toEqual({ provider: 'anthropic', model: 'claude-brand-new-9-9', prices: { input: 6, output: 30, cacheRead: 6, cacheWrite: 7.5 } });
  });

  it('price flags do not need the list at all', async () => {
    const t = headless({ fetch: async () => Promise.reject(new Error('offline')) });
    await t.run({ 'chat-model': 'claude-brand-new-9-9', 'chat-input': '6', 'chat-output': '30', 'chat-cache-write': '7.5', yes: true });
    expect(t.config().chat.model).toBe('claude-brand-new-9-9');
    expect(t.output()).toMatch(/could not be read/);
  });

  it('a list that cannot be read without price flags exits 2', async () => {
    const t = headless({ fetch: async () => Promise.reject(new Error('offline')) });
    await expect(t.run({ ...OPENAI_CHAT, yes: true })).rejects.toThrow(UsageError);
    expect(t.file()).toBe(MODEL_YAML);
  });

  it('a price flag changes the price of the model already there', async () => {
    const t = headless();
    await t.run({ 'chat-output': '11', yes: true });
    expect(t.config().chat.prices).toEqual({ input: 2, output: 11, cacheRead: 0.1, cacheWrite: 2.5 });
  });

  it('warns when a given price is below the list price', async () => {
    const t = headless();
    await t.run({ ...OPENAI_CHAT, 'chat-input': '1', yes: true });
    expect(t.config().chat.prices.input).toBe(1);
    expect(t.output()).toMatch(/WARNING.*--chat-input.*below.*stop(s)? (too )?late/i);
  });

  it('a higher input price takes the cache write up with it, unless that is given too', async () => {
    const raised = headless();
    await raised.run({ 'chat-input': '6', yes: true });
    expect(raised.config().chat.prices).toEqual({ input: 6, output: 10, cacheRead: 0.1, cacheWrite: 7.5 });
    expect(raised.output()).toMatch(/cache write .*7\.5/);

    const newModel = headless();
    await newModel.run({ ...OPENAI_CHAT, 'chat-input': '8', yes: true });
    expect(newModel.config().chat.prices.cacheWrite).toBe(10);

    const given = headless();
    await given.run({ 'chat-input': '6', 'chat-cache-write': '6', yes: true });
    expect(given.config().chat.prices.cacheWrite).toBe(6);

    // a lower input never lowers it
    const lower = headless();
    await lower.run({ 'chat-input': '1', yes: true });
    expect(lower.config().chat.prices.cacheWrite).toBe(2.5);
  });

  it('warns about a cache write below the input price', async () => {
    const t = headless();
    await t.run({ 'chat-model': 'x-new', 'chat-input': '6', 'chat-output': '30', 'chat-cache-write': '1', yes: true });
    expect(t.output()).toMatch(/WARNING.*cache write.*below.*input/i);
  });

  it('warns that a price of 0 is never counted by the spend cap', async () => {
    const t = headless();
    await t.run({ 'chat-input': '0', yes: true });
    expect(t.output()).toMatch(/WARNING.*spend cap/i);
  });

  it('a free OpenRouter model is written as free, and says so', async () => {
    const t = headless();
    await t.run({ 'chat-provider': 'openrouter', 'chat-model': 'vendor/model-a:free', yes: true });
    expect(t.config().chat.prices).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    expect(t.output()).toMatch(/free/i);
  });

  it('a paid model the list shows at 0 exits 2', async () => {
    const t = headless();
    await expect(t.run({ 'chat-provider': 'openrouter', 'chat-model': 'vendor/shows-zero', yes: true })).rejects.toThrow(/price of 0.*--chat-input/s);
  });

  it.each([
    [{ 'chat-provider': 'acme' }, '--chat-provider'],
    [{ 'chat-provider': 'openai' }, '--chat-model'],
    [{ 'judge-provider': 'openai' }, '--judge-model'],
    [{ 'chat-model': 'two words' }, '--chat-model'],
    [{ 'chat-model': 'sk-SENTINEL' }, '--chat-model'],
    [{ 'chat-input': 'cheap' }, '--chat-input'],
    [{ 'chat-output': '' }, '--chat-output'],
    [{ 'judge-cache-write': '-1' }, '--judge-cache-write'],
    [{ 'judge-cache-read': 'Infinity' }, '--judge-cache-read'],
    [{ 'chat-input': '0x10' }, '--chat-input'],
    [{ 'refresh-prices': true, 'chat-model': 'x' }, '--refresh-prices'],
  ])('%j is refused before anything is read or written, repeating no value', async (flags, named) => {
    const t = headless();
    const error = await t.run({ ...flags, yes: true }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(UsageError);
    expect(String(error)).toContain(named);
    expect(String(error)).not.toMatch(/SENTINEL|cheap|two words/);
    expect(t.net.calls).toEqual([]);
    expect(t.file()).toBe(MODEL_YAML);
  });

  it('without flags keeps the file as it is', async () => {
    const t = headless();
    await t.run({});
    expect(t.file()).toBe(MODEL_YAML);
  });

  it('through `portfolio provider`: exit 2 with the price flags, nothing recorded', async () => {
    const root = tempRoot();
    mkdirSync(join(root, 'content/assistant'), { recursive: true });
    writeFileSync(join(root, MODEL_FILE), MODEL_YAML);
    const out: string[] = [];
    const code = await main(['provider', '--chat-model', 'claude-brand-new-9-9', '--yes'], {
      steps: STEPS,
      actions: [],
      tty: false,
      log: (line) => void out.push(line),
      error: (line) => void out.push(line),
      context: (interactive) => fakeContext({ interactive, root, fetch: network().fetch }).ctx,
    });
    expect(code).toBe(2);
    expect(out.join('\n')).toContain('--chat-input');
    expect(readState(root).steps).toEqual({});
  });
});

describe('what it says after a change', () => {
  it('names the push only after the check that origin is the saved repo, or your own when none is saved', async () => {
    const t = headless();
    writeState(t.root, { github: { repo: 'me/site' } });
    await t.run({ ...OPENAI_CHAT, yes: true });
    expect(t.output()).toContain(originCheck('me/site'));
    expect(t.output().indexOf(originCheck('me/site'))).toBeLessThan(t.output().indexOf('git push origin HEAD:main'));
    const unsaved = headless();
    await unsaved.run({ ...OPENAI_CHAT, yes: true });
    expect(unsaved.output()).toContain(originCheck(undefined));
  });

  it('a new chat provider: the function needs its key BEFORE the commit is deployed', async () => {
    const t = headless();
    await t.run({ ...OPENAI_CHAT, yes: true });
    const out = t.output();
    expect(out).toMatch(/CRITICAL.*OPENAI_API_KEY.*BEFORE.*deploy/s);
    expect(out).toMatch(/secrets step FIRST.*npm run portfolio -- secrets/s);
    // read in order: nobody is told to push before they are told about the key
    expect(out.indexOf('CRITICAL')).toBeLessThan(out.indexOf('commit'));
    expect(out).toMatch(/code change.*commit.*push.*deploy/is);
    // the commands, which only the user runs, after the secrets
    expect(out).toMatch(/After the secrets step.*git add content\/assistant\/model\.yaml.*git commit -m "chore: choose the chat model".*git push origin HEAD:main/s);
    expect(out).toMatch(/production secrets are set.*push also deploys by itself.*CI/is);
    // a Deploy is only refused when main can be compared, so no more is promised
    expect(out).toMatch(/Until GitHub's main has this file, no deploy starts from here, as long as main can be compared/);
    expect(out).toMatch(/eval fingerprint changes.*warns.*until a full eval.*plain git push shows no warning.*before you push: npm run portfolio -- check/is);
    // the judge stayed on anthropic
    expect(out).toContain('ANTHROPIC_EVAL_API_KEY');
    expect(out).toContain('OPENAI_EVAL_API_KEY');
    expect(out).not.toMatch(/fallback|pnpm /i);
  });

  it('a new model on the same provider changes the fingerprint, and is not called critical', async () => {
    const t = headless();
    await t.run({ 'chat-model': 'claude-opus-5-5', yes: true });
    expect(t.output()).toMatch(/eval fingerprint changes/i);
    expect(t.output()).not.toContain('CRITICAL');
    // an earlier, uncommitted change of provider must not be forgotten
    expect(t.output()).toMatch(/ANTHROPIC_API_KEY.*npm run portfolio -- secrets/s);
    // one provider for both: no second eval key to name
    expect(t.output()).not.toContain('judge runs on');
  });

  it('a new judge or price does not change the fingerprint, and the judge provider names its eval key', async () => {
    const t = headless();
    await t.run({ 'judge-provider': 'openai', 'judge-model': 'gpt-test', yes: true });
    expect(t.output()).toMatch(/eval fingerprint stays the same/i);
    expect(t.output()).toMatch(/judge runs on openai.*OPENAI_EVAL_API_KEY.*OPENAI_API_KEY/s);
    expect(t.output()).not.toContain('CRITICAL');
  });

  it('says nothing of a deploy when nothing changes', async () => {
    const t = headless();
    await t.run({ 'chat-model': 'claude-sonnet-5-5', yes: true });
    expect(t.file()).toBe(MODEL_YAML);
    expect(t.output()).toContain('unchanged');
    expect(t.output()).not.toMatch(/commit/);
  });

  it('effort is dropped for another provider, and says so', async () => {
    const other = headless();
    await other.run({ 'chat-provider': 'openrouter', 'chat-model': 'anthropic/claude-sonnet-5.5', yes: true });
    expect(other.config().chat.effort).toBeUndefined();
    expect(other.output()).toMatch(/effort low is dropped/);
  });
});

describe('effort and a new Claude model', () => {
  const HIGH = MODEL_YAML.replace('effort: low', 'effort: high');
  const NEW = { 'chat-model': 'claude-opus-5-5', yes: true };

  it('is not carried over silently: dropped without --chat-effort, and the step says so and how to set it', async () => {
    const t = headless({}, HIGH);
    await t.run(NEW);
    expect(t.config().chat.effort).toBeUndefined();
    expect(t.output()).toMatch(/effort high is not carried over to claude-opus-5-5.*every chat turn fails.*--chat-effort high/);
    expect(t.output()).toMatch(/New chat: claude-opus-5-5 .*no effort/);
  });

  it('is kept or changed by --chat-effort', async () => {
    const t = headless({}, HIGH);
    await t.run({ ...NEW, 'chat-effort': 'medium' });
    expect(t.config().chat).toMatchObject({ model: 'claude-opus-5-5', effort: 'medium' });
    expect(t.output()).toMatch(/effort: medium/);
  });

  it('--chat-effort alone sets it on the model there, which changes the fingerprint', async () => {
    const t = headless();
    await t.run({ 'chat-effort': 'high', yes: true });
    expect(t.config().chat).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'high' });
    expect(t.output()).toMatch(/eval fingerprint changes/);
    // and the same value changes nothing
    const same = headless();
    await same.run({ 'chat-effort': 'low', yes: true });
    expect(same.file()).toBe(MODEL_YAML);
  });

  it('the model staying keeps it, whatever else changes', async () => {
    const t = headless({}, HIGH);
    await t.run({ 'judge-model': 'claude-sonnet-5-5', 'chat-output': '11', yes: true });
    expect(t.config().chat.effort).toBe('high');
    expect(t.output()).toMatch(/eval fingerprint stays the same/);
  });

  it.each([
    [[true], 'high'],
    [[false], undefined],
  ])('at a prompt it is kept only when confirmed, and the default is to drop it (%j)', async (answer, effort) => {
    const t = setup({ env: { ANTHROPIC_API_KEY: 'sk-x' }, answers: ['change', 'anthropic', 'claude-opus-5-5', ...answer, 'keep', true] }, HIGH);
    await t.run();
    expect(t.config().chat.effort).toBe(effort);
    const asked = t.asked.find((a) => a.kind === 'confirm' && a.message.includes('effort'));
    expect(asked).toMatchObject({ initial: false });
    expect(t.output()).toMatch(effort ? /effort high is kept/ : /effort high is not carried over/);
  });

  it.each([
    [{ 'chat-effort': 'max' }],
    [{ 'chat-effort': 'high', 'chat-provider': 'openai', 'chat-model': 'gpt-test' }],
  ])('%j is refused before anything is read', async (flags) => {
    const t = headless();
    await expect(t.run({ ...flags, yes: true })).rejects.toThrow(/--chat-effort/);
    expect(t.net.calls).toEqual([]);
    expect(t.file()).toBe(MODEL_YAML);
  });
});

describe('OpenRouter: the price ceiling and the cache prices', () => {
  const ROUTER = { 'chat-provider': 'openrouter', 'chat-model': 'anthropic/claude-sonnet-5.5', yes: true };

  it('says where each upstream price is, that max_price excludes dearer ones, and names all four price flags', async () => {
    const t = headless();
    await t.run(ROUTER);
    const out = t.output();
    expect(out).toContain('https://openrouter.ai/api/v1/models/anthropic/claude-sonnet-5.5/endpoints');
    expect(out).toMatch(/max_price.*never uses a provider dearer.*fails/);
    for (const flag of ['--chat-input', '--chat-output', '--chat-cache-read', '--chat-cache-write']) expect(out).toContain(flag);
  });

  it('says it in the guided setup too, with the judge flags for the judge, and for a model that is kept', async () => {
    const t = setup({ answers: ['keep', 'change', 'openrouter', 'anthropic/claude-opus-5.5', true] });
    await t.run();
    expect(t.output()).toContain('/api/v1/models/anthropic/claude-opus-5.5/endpoints');
    expect(t.output()).toMatch(/--judge-input.*--judge-output.*--judge-cache-read.*--judge-cache-write/);
    const kept = setup({ answers: ['keep', 'keep', true] }, withRouter({ input: 2, output: 10, cacheRead: 2, cacheWrite: 2.5 }));
    await kept.run();
    expect(kept.output()).toContain('/api/v1/models/anthropic/claude-sonnet-5.5/endpoints');
  });

  it('writes the cache read at the input price, since max_price caps no cache price', async () => {
    const t = headless();
    await t.run(ROUTER);
    expect(t.config().chat.prices).toEqual({ input: 2, output: 10, cacheRead: 2, cacheWrite: 2.5 });
    expect(t.output()).toMatch(/cache read price is written as 2/);
    // a flag below it is raised too, and so is a higher input
    const low = headless();
    await low.run({ ...ROUTER, 'chat-input': '5', 'chat-cache-read': '0.1' });
    expect(low.config().chat.prices.cacheRead).toBe(5);
  });

  it('raises it for a model already in the file, and for the judge', async () => {
    const t = headless({}, withRouter({ input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }));
    await t.run({ yes: true });
    expect(t.config().chat.prices.cacheRead).toBe(2);
    const judge = headless();
    await judge.run({ 'judge-provider': 'openrouter', 'judge-model': 'anthropic/claude-opus-5.5', yes: true });
    expect(judge.config().judge.prices.cacheRead).toBe(4);
  });

  it('raises it when typed lower at a prompt', async () => {
    const t = setup({ answers: ['change', 'openrouter', 'vendor/unlisted', '3', '9', '4', '1', 'keep', true] });
    await t.run();
    expect(t.config().chat.prices).toEqual({ input: 3, output: 9, cacheRead: 3, cacheWrite: 4 });
  });

  it('warns when the list has a dearer cache write than the one configured', async () => {
    const t = headless({}, withRouter({ input: 2, output: 10, cacheRead: 2, cacheWrite: 2 }));
    await t.run({});
    expect(t.output()).toMatch(/WARNING: the list shows a cache write price of 2\.5 .*configured 2\b.*too late/);
    const fine = headless();
    await fine.run(ROUTER);
    expect(fine.output()).not.toMatch(/WARNING: the list shows a cache write/);
  });

  it.each([
    ['is not on the list', {}],
    ['cannot be looked up, as the list cannot be read', { fetch: async () => Promise.reject(new Error('offline')) }],
  ])('says that max_price is the ceiling for a model that %s too, without an address for its prices', async (_why, options) => {
    const t = headless(options);
    await t.run({ 'chat-provider': 'openrouter', 'chat-model': 'vendor/unlisted', 'chat-input': '3', 'chat-output': '9', 'chat-cache-write': '4', yes: true });
    expect(t.output()).toMatch(/chat vendor\/unlisted: .*max_price.*never uses a provider dearer.*fails/);
    for (const flag of ['--chat-input', '--chat-output', '--chat-cache-read', '--chat-cache-write']) expect(t.output()).toContain(`${flag} <price>`);
    expect(t.output()).not.toContain('/endpoints');
    expect(t.output()).not.toMatch(/WARNING: the list shows a cache write/);
  });

  it('says nothing of it for another provider', async () => {
    const t = headless();
    await t.run({ ...OPENAI_CHAT, yes: true });
    expect(t.output()).not.toMatch(/max_price|endpoints/);
  });
});

describe('a "~" alias on OpenRouter', () => {
  const ALIAS = '~anthropic/claude-sonnet-latest';
  const ALIAS_FILE = withEntries(MODEL_YAML, { chat: { provider: 'openrouter', model: ALIAS, prices: { input: 2, output: 10, cacheRead: 2, cacheWrite: 2.5 } } });

  it.each(['chat', 'judge'])('is refused as a --%s-model flag before anything is read', async (role) => {
    const t = headless();
    await expect(t.run({ [`${role}-provider`]: 'openrouter', [`${role}-model`]: ALIAS, yes: true })).rejects.toThrow(/alias.*get dearer/);
    expect(t.net.calls).toEqual([]);
  });

  it('is not offered, and is refused when typed', async () => {
    const t = setup({ fetch: network({ openrouter: { data: [...FIXTURE_LIST, { id: ALIAS, pricing: { prompt: '0.000002', completion: '0.00001' } }] } }).fetch, answers: ['change', 'openrouter', '+type', ALIAS, 'anthropic/claude-sonnet-5.5', 'keep', true] });
    await t.run();
    expect(t.config().chat.model).toBe('anthropic/claude-sonnet-5.5');
    expect(t.asked.flatMap((a) => a.values ?? [])).not.toContain(ALIAS);
    expect(t.output()).toMatch(/alias/);
  });

  it('is not the default when the one in the file is changed', async () => {
    const t = setup({ answers: ['change', 'openrouter', '+type', '', 'anthropic/claude-sonnet-5.5', 'keep', true] }, ALIAS_FILE);
    await t.run();
    expect(t.asked.filter((a) => a.kind === 'text')[0]?.message).not.toContain(ALIAS);
    expect(t.config().chat.model).toBe('anthropic/claude-sonnet-5.5');
  });

  it('already in the file is not kept', async () => {
    const mine = ALIAS_FILE;
    const t = headless({}, mine);
    await expect(t.run({})).rejects.toThrow(/alias.*--chat-model/);
    const guided = setup({ answers: ['keep'] }, mine);
    await expect(guided.run()).rejects.toThrow(IncompleteError);
    const change = headless({}, mine);
    await change.run({ 'chat-model': 'anthropic/claude-sonnet-5.5', yes: true });
    expect(change.config().chat.model).toBe('anthropic/claude-sonnet-5.5');
  });
});

describe('--refresh-prices', () => {
  const stale = MODEL_YAML.replace('input: 2, output: 10', 'input: 1, output: 9');

  it('--refresh-prices --yes keeps a higher price, and only --allow-lower takes the list', async () => {
    const dearer = MODEL_YAML.replace('input: 2, output: 10', 'input: 3, output: 15');
    const t = headless({}, dearer);
    await t.run({ 'refresh-prices': true, yes: true });
    expect(t.file()).toBe(dearer);
    expect(t.output()).toMatch(/the list is lower: input 3 -> 2, output 15 -> 10.*--allow-lower/);

    const unconfirmed = headless({}, dearer);
    await expect(unconfirmed.run({ 'refresh-prices': true, 'allow-lower': true })).rejects.toThrow(/--yes/);
    expect(unconfirmed.file()).toBe(dearer);

    const lowered = headless({}, dearer);
    await lowered.run({ 'refresh-prices': true, 'allow-lower': true, yes: true });
    expect(lowered.file()).toBe(MODEL_YAML);
  });

  it('--allow-lower means nothing without --refresh-prices, and is refused', async () => {
    const t = headless();
    await expect(t.run({ 'allow-lower': true, yes: true })).rejects.toThrow(/--allow-lower.*--refresh-prices/);
    expect(t.net.calls).toEqual([]);
  });

  it('takes no effort either', async () => {
    await expect(headless().run({ 'refresh-prices': true, 'chat-effort': 'high', yes: true })).rejects.toThrow(UsageError);
  });

  it('rewrites only the prices, after --yes', async () => {
    const dry = headless({}, stale);
    await expect(dry.run({ 'refresh-prices': true })).rejects.toThrow(MissingFlagError);
    expect(dry.output()).toContain('input 1 -> 2');
    expect(dry.file()).toBe(stale);

    const t = headless({}, stale);
    await t.run({ 'refresh-prices': true, yes: true });
    expect(t.file()).toBe(MODEL_YAML);
    expect(t.output()).toMatch(/commit.*push/is);
    expect(t.output()).toMatch(/fingerprint stays the same/i);
  });

  it('writes what it can, then exits 2 naming the flags for what it cannot price', async () => {
    const t = headless({}, stale.replace('model: claude-opus-5-5', 'model: claude-unlisted-9'));
    await expect(t.run({ 'refresh-prices': true, yes: true })).rejects.toThrow(/judge.*--judge-input.*--judge-output.*--judge-cache-write/s);
    expect(t.config().chat.prices.input).toBe(2);
    expect(t.config().judge.prices.input).toBe(4);
  });

  it('for an alias in the file it names --model, not price flags that would be refused', async () => {
    const alias = '~anthropic/claude-sonnet-latest';
    const t = headless({}, withEntries(MODEL_YAML, { chat: { provider: 'openrouter', model: alias, prices: { input: 2, output: 10, cacheRead: 2, cacheWrite: 2.5 } } }));
    const error = (await t.run({ 'refresh-prices': true, yes: true }).catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(UsageError);
    expect(error.message).toMatch(/No list price for: chat.*--chat-model.*alias/s);
    expect(error.message).not.toMatch(/--chat-input|--chat-cache-write/);
  });

  it('a list that cannot be read changes nothing', async () => {
    const t = headless({ fetch: async () => Promise.reject(new Error('offline')) }, stale);
    await expect(t.run({ 'refresh-prices': true, yes: true })).rejects.toThrow(IncompleteError);
    expect(t.file()).toBe(stale);
  });
});

describe('interactive', () => {
  const password = (asked: ReturnType<typeof setup>['asked']) => asked.filter((a) => a.kind === 'password');

  it('lists the provider models with a pasted key, which is never shown or written', async () => {
    const t = setup({ answers: ['change', 'openai', 'sk-SENTINEL-paste', 'gpt-test', 'keep', true] });
    await t.run();
    expect(t.config().chat.model).toBe('gpt-test');
    expect(password(t.asked)[0]?.message).toContain('OPENAI_API_KEY');
    expect(t.asked.find((a) => a.values?.includes('gpt-test-pro'))).toBeDefined();
    const sent = t.net.calls.filter((c) => JSON.stringify(c.headers).includes('SENTINEL'));
    expect(sent.map((c) => new URL(c.url).host)).toEqual(['api.openai.com']);
    expect(`${t.output()} ${t.file()} ${JSON.stringify(readState(t.root))}`).not.toContain('SENTINEL');
    expect(t.runner.calls).toEqual([]);
  });

  it('takes the key from the environment: the chat key for the chat, the eval key first for the judge', async () => {
    const env = { ANTHROPIC_API_KEY: 'sk-chat-SENTINEL', ANTHROPIC_EVAL_API_KEY: 'sk-eval-SENTINEL' };
    const t = setup({ env, answers: ['change', 'anthropic', 'claude-opus-5-5', false, 'change', 'anthropic', 'claude-sonnet-5-5', true] });
    await t.run();
    expect(password(t.asked)).toEqual([]);
    expect(t.net.calls.filter((c) => c.url.includes('api.anthropic.com')).map((c) => c.headers['authorization'])).toEqual(['Bearer sk-chat-SENTINEL', 'Bearer sk-eval-SENTINEL']);
    expect(t.output()).not.toContain('SENTINEL');
  });

  it('the judge falls back to the chat key name, and asks once per provider', async () => {
    const t = setup({ answers: ['change', 'openai', 'sk-one', 'gpt-test', 'change', 'openai', 'gpt-test-pro', true] });
    await t.run();
    expect(password(t.asked)).toHaveLength(1);
    const env = setup({ env: { OPENAI_API_KEY: 'sk-env' }, answers: ['keep', 'change', 'openai', 'gpt-test', true] });
    await env.run();
    expect(password(env.asked)).toEqual([]);
  });

  it('with no key the id is typed, and no request goes to the provider', async () => {
    const t = setup({ answers: ['change', 'openai', '', 'gpt-test', 'keep', true] });
    await t.run();
    expect(t.config().chat.model).toBe('gpt-test');
    expect(t.net.calls.every((c) => c.url.startsWith('https://openrouter.ai/'))).toBe(true);
  });

  it('a list that fails falls back to typing', async () => {
    const t = setup({
      env: { OPENAI_API_KEY: 'sk-SENTINEL' },
      fetch: fakeFetch((url) => (url.includes('openai.com') ? new Response('bad key sk-SENTINEL', { status: 401 }) : { data: FIXTURE_LIST })).fetch,
      answers: ['change', 'openai', 'gpt-test', 'keep', true],
    });
    await t.run();
    expect(t.output()).toContain('401');
    expect(t.output()).not.toContain('SENTINEL');
    expect(t.config().chat.model).toBe('gpt-test');
  });

  it('any id can be typed beside the list; what looks like a key is refused and not repeated', async () => {
    const t = setup({ env: { ANTHROPIC_API_KEY: 'sk-x' }, answers: ['change', 'anthropic', '+type', 'sk-ant-SENTINEL', 'two words', 'claude-opus-5-5', false, 'keep', true] });
    await t.run();
    expect(t.config().chat.model).toBe('claude-opus-5-5');
    expect(t.output()).not.toContain('SENTINEL');
  });

  it('searches a long list, and takes what was typed when asked to', async () => {
    const data = Array.from({ length: 60 }, (_, i) => ({ id: `vendor/m-${i}`, pricing: { prompt: '0.000001', completion: '0.000002' } }));
    const t = setup({ fetch: network({ openrouter: { data } }).fetch, answers: ['change', 'openrouter', 'm-4', 'vendor/m-41', 'keep', true] });
    await t.run();
    expect(t.config().chat.model).toBe('vendor/m-41');
    const pick = t.asked.find((a) => a.values?.includes('vendor/m-41'));
    expect(pick?.values?.length).toBeLessThanOrEqual(22);
    // no key is asked for: the OpenRouter list is public
    expect(password(t.asked)).toEqual([]);
  });

  it('no match asks for each price with the provider maximum as the default; Enter accepts it', async () => {
    const t = setup({ env: {}, answers: ['change', 'anthropic', '', 'claude-brand-new-9-9', '', '', '', '', false, 'keep', true] });
    await t.run();
    expect(t.config().chat.prices).toEqual({ input: 4, output: 20, cacheRead: 4, cacheWrite: 5 });
    const texts = t.asked.filter((a) => a.kind === 'text').map((a) => a.message);
    expect(texts.join('\n')).toMatch(/input.*Enter: 4.*output.*Enter: 20.*cache write.*Enter: 5.*cache read.*Enter: 4/s);
    expect(t.output()).toMatch(/stop early, never late/);
  });

  it('a typed input above the default raises the cache defaults after it', async () => {
    const t = setup({ answers: ['change', 'anthropic', '', 'claude-brand-new-9-9', '40', '', '', '', false, 'keep', true] });
    await t.run();
    expect(t.config().chat.prices).toEqual({ input: 40, output: 20, cacheRead: 40, cacheWrite: 50 });
  });

  it('asks again for a price that is not a number, and confirms a 0', async () => {
    const t = setup({ answers: ['change', 'anthropic', '', 'claude-brand-new-9-9', 'cheap', '0', false, '6', '', '', '', false, 'keep', true] });
    await t.run();
    expect(t.config().chat.prices.input).toBe(6);
  });

  it('with no list at all, a price has no default and must be typed', async () => {
    const t = setup({ fetch: async () => Promise.reject(new Error('offline')), answers: ['change', 'anthropic', '', 'claude-brand-new-9-9', '', '6', '30', '7.5', '6', false, 'keep', true] });
    await t.run();
    expect(t.config().chat.prices).toEqual({ input: 6, output: 30, cacheRead: 6, cacheWrite: 7.5 });
  });

  it('a no at the end writes nothing', async () => {
    const t = setup({ answers: ['change', 'openai', '', 'gpt-test', 'keep', false] });
    await expect(t.run()).rejects.toThrow(IncompleteError);
    expect(t.file()).toBe(MODEL_YAML);
  });

  it('picking the model already there keeps its prices', async () => {
    const mine = MODEL_YAML.replace('input: 2, output: 10', 'input: 3, output: 15');
    const t = setup({ answers: ['change', 'anthropic', '', 'claude-sonnet-5-5', 'keep'] }, mine);
    await t.run();
    expect(t.file()).toBe(mine);
    expect(t.output()).toContain('--refresh-prices');
    // the hint must not be a command that writes
    expect(t.output()).not.toContain('--yes');
  });
});

describe('the citation rate of the picked chat model', () => {
  const REF = 'abcdefghijklmnopqrst';
  const PROJECTS: FakeCall = { tool: 'supabase', args: ['projects', 'list', '--output-format', 'json'], stdout: JSON.stringify([{ ref: REF, name: 'site', organization_id: 'o', region: 'r' }]) };
  const KEYS: FakeCall = { tool: 'supabase', args: ['projects', 'api-keys', `--remote=${REF}`, '--reveal', '--output-format', 'json'], stdout: JSON.stringify([{ type: 'secret', api_key: 'sb_secret_SENTINEL' }]) };
  const picked = (root: string) => void writeState(root, { supabase: { ref: REF, name: 'site', orgId: 'o' } });

  async function stored(report: Record<string, unknown>) {
    const db = new FakeCorpusDb();
    const id = await db.createDraft('x');
    await db.insertDocs(id, [{ slug: 'a', type: 'how-i-work', title: 'A', url: null, frontmatter: { type: 'how-i-work', title: 'A' }, body: 'b' }]);
    const { content_hash } = await db.getVersion(id);
    await db.recordEvalPass(id, content_hash as string, report, 'a'.repeat(64), 'full', ['c1']);
    return db;
  }

  function withProject(db: FakeCorpusDb, options: FakeOptions = {}) {
    const root = tempRoot();
    picked(root);
    const opened: string[][] = [];
    const t = headless({ root, script: [PROJECTS, KEYS], corpusDb: (url, key) => (opened.push([url, key]), db), ...options });
    return { ...t, opened };
  }

  it('shows the rate of the last passing eval, from the picked project', async () => {
    const t = withProject(await stored({ provider: 'openai', model: 'gpt-test', citationRate: { cited: 27, expected: 28 } }));
    await t.run({ ...OPENAI_CHAT, yes: true });
    expect(t.output()).toMatch(/Citation rate of gpt-test .*full run.*27\/28 \(96%\)/);
    expect(t.opened).toEqual([[`https://${REF}.supabase.co`, 'sb_secret_SENTINEL']]);
    expect(t.output()).not.toContain('SENTINEL');
  });

  it.each([
    ['no run of this model', { provider: 'openai', model: 'other', citationRate: { cited: 1, expected: 1 } }],
    ['the same id on another provider', { provider: 'openrouter', model: 'gpt-test', citationRate: { cited: 1, expected: 1 } }],
    ['a report from before the rate was stored', { provider: 'openai', model: 'gpt-test' }],
    ['a report with a rate that is not numbers', { provider: 'openai', model: 'gpt-test', citationRate: { cited: 'x' } }],
  ])('says there is none for %s', async (_what, report) => {
    const t = withProject(await stored(report));
    await t.run({ ...OPENAI_CHAT, yes: true });
    expect(t.output()).toMatch(/Citation rate: no stored eval of gpt-test/);
  });

  it('says n/a when no case had to cite', async () => {
    const t = withProject(await stored({ provider: 'openai', model: 'gpt-test', citationRate: { cited: 0, expected: 0 } }));
    await t.run({ ...OPENAI_CHAT, yes: true });
    expect(t.output()).toMatch(/Citation rate.*n\/a/);
  });

  it('skips it, saying so, with no picked project', async () => {
    const t = headless();
    await t.run({ ...OPENAI_CHAT, yes: true });
    expect(t.output()).toMatch(/Citation rate: not looked up.*no Supabase project/);
    expect(t.runner.calls).toEqual([]);
  });

  it('a database that fails never fails the picker, and its message shows no key', async () => {
    const db = new FakeCorpusDb();
    db.lastCitationRate = async () => Promise.reject(new Error('read the last eval: bad JWT sb_secret_SENTINEL'));
    const t = withProject(db);
    await t.run({ ...OPENAI_CHAT, yes: true });
    expect(t.config().chat.model).toBe('gpt-test');
    expect(t.output()).toMatch(/Citation rate: not looked up.*read the last eval/);
    expect(t.output()).not.toContain('SENTINEL');
  });

  it('a CLI that is not logged in never fails the picker', async () => {
    const t = withProject(new FakeCorpusDb(), { script: [{ ...PROJECTS, stdout: '', stderr: 'not logged in', code: 1 }] });
    await t.run({ ...OPENAI_CHAT, yes: true });
    expect(t.config().chat.model).toBe('gpt-test');
    expect(t.output()).toMatch(/Citation rate: not looked up/);
  });
});
