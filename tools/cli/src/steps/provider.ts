// The chat and judge models and their prices, written to content/assistant/model.yaml. A price is never invented: it comes
// from OpenRouter's public list, a flag or an answer. A provider key typed or read here only lists models, and is never kept.
import { resolveTarget } from '@portfolio/corpus-tools/target';
import { PROVIDER_KEY_NAMES } from '@portfolio/corpus-tools/eval-keys';
import { portfolioCommand } from '@portfolio/platform-tools/commands';
import { redact } from '@portfolio/platform-tools/run';
import { originCheck } from '@portfolio/platform-tools/shipped';
import { readState } from '@portfolio/platform-tools/state';
import { EFFORTS, PROVIDERS, type Effort, type ModelConfig, type Prices, type Provider } from '@portfolio/shared';
import {
  defaultPrice, describePrices, filledCacheWrite, floorCacheRead, isAlias, listedCacheWrite, listModels, MODEL_FILE, offered,
  openrouterList, PRICE_KEYS, quoteFor, readModelFile, refreshPrices, ROLES, saveModelFile, withEntries, type Entry,
  type OpenRouterModel, type Role,
} from '../prices';
import { confirmed, IncompleteError, MissingFlagError, UsageError, type Context, type Flags, type Step, type StepStatus } from '../step';
import { explainKey } from '../keyHelp';

type PriceKey = keyof Prices;
const PRICE_FLAGS: Record<PriceKey, string> = { input: 'input', output: 'output', cacheRead: 'cache-read', cacheWrite: 'cache-write' };
const PRICE_NAMES: Record<PriceKey, string> = { input: 'input', output: 'output', cacheRead: 'cache read', cacheWrite: 'cache write' };
const ASK_ORDER: PriceKey[] = ['input', 'output', 'cacheWrite', 'cacheRead'];
const CHOICE_FLAGS = [...ROLES.flatMap((role) => ['provider', 'model', ...Object.values(PRICE_FLAGS)].map((name) => `${role}-${name}`)), 'chat-effort'];
/** Above this many ids, they are searched rather than all shown. */
const SHOW_ALL = 40;
const MATCHES = 20;
const TYPE_IT = '+type';

const priceFlags = (role: Role) => `--${role}-input, --${role}-output and --${role}-cache-write (and --${role}-cache-read, which counts as input when left out)`;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Plain decimals only: Number() would also read '', hex and Infinity. */
const parsePrice = (raw: string): number | undefined => (/^(\d+(\.\d*)?|\.\d+)(e-?\d+)?$/i.test(raw.trim()) && Number.isFinite(Number(raw)) ? Number(raw) : undefined);

/** Why this cannot be a model id, or null. The id is committed, so a pasted key must not pass. */
function idProblem(id: string): string | null {
  if (!/^\S+$/.test(id)) return 'a model id has no spaces and is not empty';
  if (isAlias(id)) return 'an id starting with ~ is an alias: the model behind it can change and get dearer, so pick the model\'s own id';
  return /^sk-/i.test(id) ? 'that looks like an API key, not a model id. A key never goes there; if it is a real one, treat it as exposed and replace it' : null;
}

type Wish = { provider?: Provider; model?: string; prices: Partial<Prices> };

/** Everything wrong with the flags is said before anything is read, and no value is repeated: it may be a secret. */
function readFlags(flags: Flags): Record<Role, Wish> {
  const wish = (role: Role): Wish => {
    const provider = flags[`${role}-provider`];
    if (provider !== undefined && !PROVIDERS.includes(provider as Provider)) throw new UsageError(`--${role}-provider is one of ${PROVIDERS.join(', ')}. Nothing was done.`);
    const model = flags[`${role}-model`];
    const problem = typeof model === 'string' ? idProblem(model) : null;
    if (problem) throw new UsageError(`--${role}-model cannot be used: ${problem}. Nothing was done.`);
    const prices: Partial<Prices> = {};
    for (const key of PRICE_KEYS) {
      const raw = flags[`${role}-${PRICE_FLAGS[key]}`];
      if (raw === undefined) continue;
      const price = parsePrice(String(raw));
      if (price === undefined) throw new UsageError(`--${role}-${PRICE_FLAGS[key]} is a price in USD per 1M tokens: a number, 0 or more. Nothing was done.`);
      prices[key] = price;
    }
    return { ...(provider !== undefined && { provider: provider as Provider }), ...(typeof model === 'string' && { model }), prices };
  };
  return { chat: wish('chat'), judge: wish('judge') };
}

function readEffort(flags: Flags): Effort | undefined {
  const effort = flags['chat-effort'];
  if (effort !== undefined && !EFFORTS.includes(effort as Effort)) throw new UsageError(`--chat-effort is one of ${EFFORTS.join(', ')}. Nothing was done.`);
  return effort as Effort | undefined;
}

/** The public list, fetched once and only when a price or an OpenRouter id is needed; null when it cannot be read. */
function publicList(ctx: Context): () => Promise<OpenRouterModel[] | null> {
  let list: Promise<OpenRouterModel[] | null> | undefined;
  return () =>
    (list ??= openrouterList(ctx.fetch).catch((error: unknown) => {
      ctx.log(message(error));
      return null;
    }));
}

type Session = { ctx: Context; list: () => Promise<OpenRouterModel[] | null>; keys: Map<Provider, string> };

/** The key that lists a provider's models: the environment's (never a .env file), else a hidden paste, kept for this run only. */
async function listingKey({ ctx, keys }: Session, role: Role, provider: Provider): Promise<string> {
  const names = PROVIDER_KEY_NAMES[provider];
  // the judge is an eval, which takes its own key first
  for (const name of role === 'judge' ? [names.eval, names.chat] : [names.chat]) {
    const value = (ctx.env[name] ?? '').trim();
    if (value === '') continue;
    ctx.log(`Listing ${provider} models with ${name} from your environment.`);
    return value;
  }
  const kept = keys.get(provider);
  if (kept !== undefined) return kept;
  explainKey(ctx, names.chat);
  const pasted = (await ctx.ui.password(`${names.chat}: paste your key to list the ${provider} models (hidden, used only for that, not saved). Enter skips: you type the id.`)).trim();
  keys.set(provider, pasted);
  return pasted;
}

/** The ids to offer, or null when there is no list to show. */
async function idsFor(session: Session, role: Role, provider: Provider): Promise<string[] | null> {
  if (provider === 'openrouter') {
    const list = await session.list();
    return list && offered(list.map((m) => m.id));
  }
  const key = await listingKey(session, role, provider);
  if (key === '') return null;
  try {
    return await listModels(provider, key, session.ctx.fetch);
  } catch (error) {
    session.ctx.log(redact(message(error), [key]));
    return null;
  }
}

async function typeId(ctx: Context, question: string, fallback: string): Promise<string> {
  for (;;) {
    const id = (await ctx.ui.text(question, fallback)).trim();
    const problem = idProblem(id);
    if (!problem) return id;
    ctx.log(`That cannot be used: ${problem}.`);
  }
}

/** Any id is allowed, listed or not. */
async function chooseModel(ctx: Context, role: Role, ids: string[] | null, current: string): Promise<string> {
  const typed = () => typeId(ctx, `Model id for the ${role} (any id works)${current && `, Enter: ${current}`}`, current);
  if (!ids || ids.length === 0) return typed();
  const offer = async (values: string[], first: { value: string; label: string }) => {
    const picked = await ctx.ui.select(`Which ${role} model?`, [first, ...values.map((value) => ({ value, label: value }))]);
    return picked === first.value ? null : picked;
  };
  if (ids.length <= SHOW_ALL) return (await offer(ids, { value: TYPE_IT, label: 'Type another id' })) ?? typed();
  const search = await typeId(ctx, `${ids.length} models: type the ${role} model id, or part of it to search${current && `, Enter: ${current}`}`, current);
  if (search === current || ids.includes(search)) return search;
  const found = ids.filter((id) => id.toLowerCase().includes(search.toLowerCase()));
  if (found.length === 0) {
    ctx.log(`${search} is not on the list. Any id is allowed, so it is used as typed.`);
    return search;
  }
  if (found.length > MATCHES) ctx.log(`${found.length} ids match: the first ${MATCHES} are shown.`);
  return (await offer(found.slice(0, MATCHES), { value: search, label: `Use "${search}" as typed` })) ?? search;
}

type Picked = { provider: Provider; model: string };

async function choose(session: Session, role: Role, current: Picked): Promise<Picked> {
  const { ctx } = session;
  const action = await ctx.ui.select(`The ${role} model is ${current.model} (${current.provider}).`, [
    { value: 'keep', label: `Keep ${current.model}` },
    { value: 'change', label: 'Change it' },
  ]);
  if (action === 'keep') return current;
  const ordered = [current.provider, ...PROVIDERS.filter((p) => p !== current.provider)];
  const provider = await ctx.ui.select<Provider>(`Which provider for the ${role}?`, ordered.map((value) => ({ value, label: value })));
  // an id that cannot be used is never offered as the default
  const fallback = provider === current.provider && !idProblem(current.model) ? current.model : '';
  const model = await chooseModel(ctx, role, await idsFor(session, role, provider), fallback);
  return { provider, model };
}

async function askPrice(ctx: Context, role: Role, key: PriceKey, fallback: number | undefined): Promise<number> {
  const question = `${role} ${PRICE_NAMES[key]} price, USD per 1M tokens${fallback === undefined ? '' : ` (Enter: ${fallback})`}`;
  for (;;) {
    const price = parsePrice(await ctx.ui.text(question, fallback === undefined ? '' : String(fallback)));
    if (price === undefined) ctx.log('A price is a number, 0 or more.');
    else if (price > 0 || (await ctx.ui.confirm('0 means this costs nothing, so the spend cap never counts it. Is it really free?', false))) return price;
  }
}

function warnPrices(ctx: Context, role: Role, given: Partial<Prices>, listed: Prices | null): void {
  for (const key of PRICE_KEYS) {
    const price = given[key];
    if (price === undefined) continue;
    const flag = `--${role}-${PRICE_FLAGS[key]}`;
    if (listed && price < listed[key]) ctx.log(`WARNING: ${flag} is below the list's price (${price} < ${listed[key]}): if the real price is higher, the spend cap stops too late.`);
    else if (price === 0) ctx.log(`WARNING: ${flag} is 0, so the spend cap never counts those tokens. Only for a model that is really free.`);
  }
}

/** `base` with the flags over it. A higher input takes the cache write up with it, unless that was given too. */
function withGiven(ctx: Context, role: Role, base: Prices, given: Partial<Prices>): Prices {
  const prices = { ...base, ...given };
  if (given.cacheWrite === undefined && prices.input > base.input && prices.cacheWrite < filledCacheWrite(prices.input)) {
    prices.cacheWrite = filledCacheWrite(prices.input);
    ctx.log(`${role}: the cache write price goes up with the input, to ${prices.cacheWrite} (1.25 x input). Pass --${role}-cache-write to set it yourself.`);
  }
  return prices;
}

function warnCacheWrite(ctx: Context, role: Role, { input, cacheWrite }: Prices): void {
  if (cacheWrite < input) ctx.log(`WARNING: the ${role} cache write price (${cacheWrite}) is below its input price (${input}). Unless your provider really charges less for it, the spend cap stops too late.`);
}

/** max_price has no cap for cache reads, so on OpenRouter they are never written below input. */
function floored(ctx: Context, role: Role, provider: Provider, prices: Prices): Prices {
  const next = floorCacheRead(provider, prices);
  if (next !== prices) ctx.log(`${role}: the cache read price is written as ${next.cacheRead}, the input price, not ${prices.cacheRead}: max_price cannot cap what an OpenRouter provider charges for a cache read.`);
  return next;
}

/** What a user of an OpenRouter model has to know: its providers differ in price, and the configured prices are the ceiling. */
async function openrouterNotes(session: Session, role: Role, model: string, prices: Prices): Promise<void> {
  const list = await session.list();
  const listed = list?.some((m) => m.id === model) ?? false;
  const flags = Object.values(PRICE_FLAGS).map((name) => `--${role}-${name} <price>`);
  // the ceiling holds for every id; only a listed one has a page of its providers' prices
  const about = listed
    ? `OpenRouter's list shows one price per model, and the providers it routes to can charge several times more. Each one's prices: https://openrouter.ai/api/v1/models/${model}/endpoints.`
    : `${list ? "it is not on OpenRouter's list" : "OpenRouter's list could not be read"}, so what its providers charge is not known here, and they can differ several times over.`;
  session.ctx.log(
    `${role} ${model}: ${about} Every ${role} request sends your input and output price as provider.max_price, so OpenRouter never uses a provider dearer than them, and the call fails if none is within them. To allow a dearer one, give all four prices its figures: ${portfolioCommand('provider', ...flags, '--yes')}. max_price caps no cache price.`,
  );
  if (!list || !listed) return;
  const dearest = listedCacheWrite(model, list);
  if (dearest > prices.cacheWrite) {
    session.ctx.log(`WARNING: the list shows a cache write price of ${dearest} for ${model}, above the configured ${prices.cacheWrite}. max_price cannot cap it, so the spend cap stops too late. Raise it with --${role}-cache-write.`);
  }
}

/**
 * The chat's effort: undefined leaves the file's, null removes it. Some Claude models reject effort and then every chat turn
 * fails, so a new Claude model keeps it only by flag or by a yes at a prompt.
 */
async function effortFor(ctx: Context, current: ModelConfig['chat'], picked: Picked, wanted: Effort | undefined): Promise<Effort | null | undefined> {
  const old = current.effort;
  if (picked.provider !== 'anthropic') {
    if (old) ctx.log(`effort ${old} is dropped: only provider anthropic has it.`);
    return undefined;
  }
  if (wanted !== undefined) {
    ctx.log(`effort: ${wanted} (from --chat-effort).`);
    return wanted;
  }
  if (old === undefined || (picked.model === current.model && picked.provider === current.provider)) return undefined;
  const risk = 'Some Claude models reject effort, and then every chat turn fails.';
  if (ctx.interactive && (await ctx.ui.confirm(`Keep effort ${old} for ${picked.model}? ${risk}`, false))) {
    ctx.log(`effort ${old} is kept for ${picked.model}.`);
    return old;
  }
  ctx.log(`effort ${old} is not carried over to ${picked.model}. ${risk} If this model takes it: ${portfolioCommand('provider', '--chat-effort', old, '--yes')}`);
  return null;
}

/** For a model new to the file: the list's price with any flag over it, else every price from flags or from the user. */
async function newPrices(session: Session, role: Role, { provider, model }: Picked, given: Partial<Prices>): Promise<Prices> {
  const { ctx } = session;
  const list = await session.list();
  const found = list ? quoteFor(provider, model, list) : { prices: null, reason: 'the list could not be read' };
  warnPrices(ctx, role, given, found.prices);
  if (found.prices) {
    for (const note of found.notes) ctx.log(`${role} ${model}: ${note}.`);
    return withGiven(ctx, role, found.prices, given);
  }
  let fallback: Prices | undefined;
  try {
    if (list) fallback = defaultPrice(provider, list);
  } catch (error) {
    ctx.log(message(error));
  }
  const { input, output, cacheWrite } = given;
  if (input !== undefined && output !== undefined && cacheWrite !== undefined) return { input, output, cacheRead: given.cacheRead ?? input, cacheWrite };

  const why = `No price for the ${role} model ${model} from OpenRouter's public list: ${found.reason}.`;
  const reference = fallback ? ` The highest ${provider} prices on the list are ${describePrices(fallback)}.` : '';
  if (!ctx.interactive) {
    throw new UsageError(`${why} A price is never invented, even with --yes: pass ${priceFlags(role)}, in USD per 1M tokens, taking the highest price tier of the provider.${reference} Nothing was changed.`);
  }
  ctx.log(why);
  if (fallback) {
    ctx.log(`Each default below is the highest ${provider} price on the list, so the spend cap can stop early, never late. It may be far above the real price, and then the monthly cap stops the chat after few messages: enter your provider's real prices (the highest tier) if you know them.`);
  }
  const asked: Partial<Prices> = { ...given };
  for (const key of ASK_ORDER) {
    // a cache default is never below what the input just typed implies
    const least = key === 'cacheWrite' ? filledCacheWrite(asked.input ?? 0) : key === 'cacheRead' ? (asked.input ?? 0) : 0;
    asked[key] ??= await askPrice(ctx, role, key, fallback && Math.max(fallback[key], least));
  }
  return asked as Prices;
}

/** The entry to write for a role, or null when its model and prices stay. */
async function entryFor(session: Session, role: Role, current: Entry, picked: Picked, given: Partial<Prices>): Promise<Entry | null> {
  const { ctx } = session;
  const same = picked.provider === current.provider && picked.model === current.model;
  let prices = current.prices;
  if (!same) prices = await newPrices(session, role, picked, given);
  else if (Object.keys(given).length > 0) {
    const list = await session.list();
    warnPrices(ctx, role, given, list ? quoteFor(picked.provider, picked.model, list).prices : null);
    prices = withGiven(ctx, role, current.prices, given);
  }
  prices = floored(ctx, role, picked.provider, prices);
  if (same && PRICE_KEYS.every((key) => prices[key] === current.prices[key])) return null;
  warnCacheWrite(ctx, role, prices);
  return { ...picked, prices };
}

/** From the picked hosted project. It is only information, so nothing here can fail the step. */
async function showCitationRate(ctx: Context, { provider, model }: Picked): Promise<void> {
  const skipped = (why: string) => ctx.log(`Citation rate: not looked up (${why}).`);
  let key = '';
  try {
    const state = readState(ctx.root);
    if (!state.supabase) return skipped('no Supabase project picked yet');
    const target = await resolveTarget('prod', { state, supabase: ctx.supabase });
    key = target.serviceRoleKey;
    const rate = await ctx.corpusDb(target.url, key).lastCitationRate(provider, model);
    if (!rate) return ctx.log(`Citation rate: no stored eval of ${model} (${provider}) in ${state.supabase.name}. Only passing evals are stored.`);
    const share = rate.expected > 0 ? `${rate.cited}/${rate.expected} (${Math.floor((rate.cited / rate.expected) * 100)}%)` : 'n/a: no case had to cite';
    ctx.log(`Citation rate of ${model} in its last passing eval (${rate.mode ?? 'unknown'} run, ${rate.passedAt.slice(0, 10)}): ${share}`);
  } catch (error) {
    skipped(redact(message(error), [key]));
  }
}

/** What the user has to do for a written change to be safe and live. */
function whatNext(ctx: Context, before: ModelConfig, after: ModelConfig): void {
  const { chat, judge } = after;
  const keyName = PROVIDER_KEY_NAMES[chat.provider].chat;
  const secrets = portfolioCommand('secrets');
  ctx.log(`Written: ${MODEL_FILE}.`);
  if (chat.provider !== before.chat.provider) {
    ctx.log(
      `CRITICAL: the chat provider changed from ${before.chat.provider} to ${chat.provider}. The chat function needs ${keyName} BEFORE this commit is deployed, or the live chat breaks. Run the secrets step FIRST: ${secrets} (in the guided setup it comes next). Only then push.`,
    );
  } else {
    // also covers an earlier change of provider that is not deployed yet
    ctx.log(`Before you push: the chat function must have ${keyName}, the key of ${chat.provider}. If it was never set there, run ${secrets} first.`);
  }
  ctx.log(
    `This is a code change, which takes effect when it is deployed. After the secrets step, commit it and push it yourself. ${originCheck(readState(ctx.root).github?.repo)}\n  git add ${MODEL_FILE}\n  git commit -m "chore: choose the chat model"\n  git push origin HEAD:main\nOnce the production secrets are set, that push also deploys by itself after CI passes, which is why the secrets come first. Until GitHub's main has this file, no deploy starts from here, as long as main can be compared with this clone. (The guided setup's secrets step asks for the push when it has finished.)`,
  );
  const fingerprinted = chat.provider !== before.chat.provider || chat.model !== before.chat.model || chat.effort !== before.chat.effort;
  ctx.log(
    fingerprinted
      ? `The eval fingerprint changes, so the CLI warns before the next release or deploy until a full eval runs: npm run corpus -- recheck --target prod (paid model calls). A plain git push shows no warning, so check before you push: ${portfolioCommand('check')}.`
      : 'The eval fingerprint stays the same: it covers the chat provider, model, effort and request, not the judge or prices.',
  );
  if (judge.provider !== chat.provider) {
    const names = (provider: Provider) => `${PROVIDER_KEY_NAMES[provider].eval} (or ${PROVIDER_KEY_NAMES[provider].chat})`;
    ctx.log(`The judge runs on ${judge.provider}, so an eval needs two keys, in .env.local or your shell: ${names(chat.provider)} for the chat and ${names(judge.provider)} for the judge.`);
  }
}

async function refresh(ctx: Context, flags: Flags): Promise<void> {
  if (CHOICE_FLAGS.some((name) => flags[name] !== undefined)) throw new UsageError('--refresh-prices takes no model or price flags: it only takes the list prices for the models in the file. Nothing was done.');
  const list = await openrouterList(ctx.fetch).catch((error: unknown) => {
    throw new IncompleteError(`${message(error)}. ${MODEL_FILE} was not changed.`);
  });
  let shown = false;
  const show = (lines: string[]) => {
    for (const line of lines) ctx.log(line);
    shown = true;
  };
  const before = readModelFile(ctx.root).config;
  const result = await refreshPrices(ctx.root, list, {
    allowLower: flags['allow-lower'] === true,
    async approve(lines) {
      show(lines);
      return confirmed(ctx, flags, `Write these prices to ${MODEL_FILE}?`, false);
    },
  });
  if (!shown) show(result.lines);
  else if (!result.written) throw new IncompleteError(`${MODEL_FILE} was not changed.`);
  if (result.written) whatNext(ctx, before, readModelFile(ctx.root).config);
  // price flags alone would be refused for a model that cannot be kept
  const ownPrices = (role: Role) => {
    const problem = idProblem(before[role].model);
    return problem ? `--${role}-model with another id (the one in the file cannot be kept: ${problem})` : priceFlags(role);
  };
  if (result.unresolved.length > 0) {
    throw new UsageError(
      `${result.written ? 'The other prices are written. ' : ''}No list price for: ${result.unresolved.join(', ')}, so those prices are as they were. To change them yourself, pass ${result.unresolved.map(ownPrices).join('; ')}, with --yes.`,
    );
  }
}

async function run(ctx: Context, flags: Flags): Promise<void> {
  if (flags['refresh-prices'] === true) return refresh(ctx, flags);
  if (flags['allow-lower'] === true) throw new UsageError('--allow-lower goes with --refresh-prices only. Nothing was done.');
  const wishes = readFlags(flags);
  const effort = readEffort(flags);
  const { text, config } = readModelFile(ctx.root);
  const flagged = CHOICE_FLAGS.some((name) => flags[name] !== undefined);
  const asking = ctx.interactive && !flagged;
  const session: Session = { ctx, list: publicList(ctx), keys: new Map() };

  if (effort !== undefined && (wishes.chat.provider ?? config.chat.provider) !== 'anthropic') throw new UsageError('--chat-effort is only for provider anthropic. Nothing was done.');
  // a new provider has no model of its own to fall back on
  for (const role of ROLES) {
    const { provider, model } = wishes[role];
    if (provider !== undefined && provider !== config[role].provider && model === undefined) throw new MissingFlagError(`--${role}-model`, `needed with a new ${role} provider`);
  }

  for (const role of ROLES) ctx.log(`${role}: ${config[role].model} (${config[role].provider}), ${describePrices(config[role].prices)}`);
  const entries: Partial<Record<Role, Entry>> = {};
  for (const role of ROLES) {
    const current = config[role];
    const wish = wishes[role];
    const picked = asking
      ? await choose(session, role, current)
      : { provider: wish.provider ?? current.provider, model: wish.model ?? current.model };
    // only a kept one can be wrong here: flags and typed ids were checked
    const problem = idProblem(picked.model);
    if (problem) throw new IncompleteError(`The ${role} model in ${MODEL_FILE} cannot be kept: ${problem}. Choose Change, or pass --${role}-model. Nothing was changed.`);
    let entry = await entryFor(session, role, current, picked, wish.prices);
    if (role === 'chat') {
      const next = await effortFor(ctx, config.chat, picked, effort);
      const changes = next !== undefined && (next ?? undefined) !== config.chat.effort;
      if (entry || changes) entry = { ...(entry ?? { ...picked, prices: current.prices }), ...(next !== undefined && { effort: next }) };
    }
    if (entry) entries[role] = entry;
    if (picked.provider === 'openrouter') await openrouterNotes(session, role, picked.model, entry?.prices ?? current.prices);
    if (role === 'chat') await showCitationRate(ctx, picked);
  }

  const next = Object.keys(entries).length > 0 ? withEntries(text, entries) : text;
  if (next === text) {
    // without --yes it only shows the changes
    ctx.log(`${MODEL_FILE} is unchanged. To compare its prices with today's list: ${portfolioCommand('provider', '--refresh-prices')}`);
    return;
  }
  for (const role of ROLES) {
    const entry = entries[role];
    if (!entry) continue;
    const kept = entry.effort === undefined ? config.chat.effort : entry.effort;
    const shownEffort = role === 'chat' && entry.provider === 'anthropic' ? `, ${kept ? `effort ${kept}` : 'no effort'}` : '';
    ctx.log(`New ${role}: ${entry.model} (${entry.provider})${shownEffort}, ${describePrices(entry.prices)}`);
  }
  if (!(await confirmed(ctx, flags, `Write ${MODEL_FILE}?`, false))) throw new IncompleteError(`${MODEL_FILE} was not changed.`);
  saveModelFile(ctx.root, next);
  whatNext(ctx, config, readModelFile(ctx.root).config);
}

export const providerStep: Step = {
  id: 'provider',
  title: 'Chat provider and model',
  options: { ...Object.fromEntries(CHOICE_FLAGS.map((name) => [name, { type: 'string' as const }])), 'refresh-prices': { type: 'boolean' }, 'allow-lower': { type: 'boolean' } },

  async detect(ctx): Promise<StepStatus> {
    try {
      readModelFile(ctx.root);
    } catch (error) {
      ctx.log(message(error));
      return 'partial';
    }
    // the file always holds some model, so only the record says it was chosen
    return readState(ctx.root).steps.provider === 'done' ? 'done' : 'todo';
  },

  run,
};
