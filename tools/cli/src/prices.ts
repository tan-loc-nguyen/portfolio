// Model lists and prices, and the writer of model.yaml. These prices drive the spend cap: it may stop early, never late.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseModelConfig } from '@portfolio/content-tools/model';
import type { Effort, ModelConfig, Prices, Provider } from '@portfolio/shared';
import { parseDocument } from 'yaml';

/** An entry of OpenRouter's /api/v1/models; `pricing` is USD per token, as strings. */
export type OpenRouterModel = { id: string; pricing?: unknown };

const OPENROUTER_MODELS = 'https://openrouter.ai/api/v1/models';
// each key goes to its own provider's host only
const LISTS = {
  anthropic: { url: 'https://api.anthropic.com/v1/models?limit=1000', headers: (key: string) => ({ authorization: `Bearer ${key}`, 'anthropic-version': '2026-10-21' }) },
  openai: { url: 'https://api.openai.com/v1/models', headers: (key: string) => ({ authorization: `Bearer ${key}` }) },
};
const MAX_PAGES = 20;

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
// an id from a list reaches the terminal and a committed file
const isListedId = (id: unknown): id is string => typeof id === 'string' && /^[\x21-\x7e]+$/.test(id);
const isBatch = (id: string) => id.endsWith(':batch');
export const isAlias = (id: string) => id.startsWith('~');
/** OpenRouter ids the chat can be pointed at: a batch variant cannot serve it, and an alias can start naming a dearer model. */
export const offered = (ids: string[]) => ids.filter((id) => !isBatch(id) && !isAlias(id)).sort();

/** One GET. No error repeats the reply or the cause: either can quote the key. */
async function getList(url: string, headers: Record<string, string>, fetchFn: typeof fetch): Promise<Json & { data: unknown[] }> {
  const what = `The model list of ${new URL(url).host}`;
  let response: Response;
  let body: unknown;
  try {
    // never followed: a redirect could take the key to another host
    response = await fetchFn(url, { headers, redirect: 'error', signal: AbortSignal.timeout(30_000) });
    body = response.ok ? await response.json() : undefined;
  } catch {
    throw new Error(`${what} could not be read`);
  }
  if (!response.ok) throw new Error(`${what} failed with HTTP ${response.status}`);
  if (!isRecord(body) || !Array.isArray(body['data'])) throw new Error(`${what} was not in the expected form`);
  return body as Json & { data: unknown[] };
}

/** The public list, which holds the prices. No key is sent. */
export async function openrouterList(fetchFn: typeof fetch = fetch): Promise<OpenRouterModel[]> {
  const { data } = await getList(OPENROUTER_MODELS, {}, fetchFn);
  return data.filter((entry): entry is OpenRouterModel => isRecord(entry) && isListedId(entry['id']));
}

/** The model ids a provider lists. `key` is not used for OpenRouter, whose list is public. */
export async function listModels(provider: Provider, key: string, fetchFn: typeof fetch = fetch): Promise<string[]> {
  if (provider === 'openrouter') return offered((await openrouterList(fetchFn)).map((m) => m.id));
  // checked here: fetch would quote the whole header in its own error
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Error(`the ${provider} key has spaces, line breaks or other characters a key cannot have`);
  const { url, headers } = LISTS[provider];
  const ids: string[] = [];
  let next = url;
  for (let page = 0; page < MAX_PAGES; page++) {
    const body = await getList(next, headers(key), fetchFn);
    ids.push(...body.data.map((entry) => (isRecord(entry) ? entry['id'] : undefined)).filter(isListedId));
    // only Anthropic pages; its newest models come first
    if (body['has_more'] !== true || typeof body['last_id'] !== 'string') return provider === 'openai' ? ids.sort() : ids;
    next = `${url}&after_id=${encodeURIComponent(body['last_id'])}`;
  }
  throw new Error(`The model list of ${new URL(url).host} has too many pages`);
}

/** `claude-sonnet-5-5` is `anthropic/claude-sonnet-5.5` there. */
export function toOpenRouterId(provider: Provider, model: string): string {
  if (provider === 'openrouter') return model;
  return `${provider}/${provider === 'anthropic' ? model.replace(/^(.*)-(\d)-(\d)(?!\d)/, '$1-$2.$3') : model}`;
}

// rounded to drop the float noise of the multiplication
const tidy = (n: number) => Number(n.toPrecision(12));

/** USD per 1M tokens; undefined when the list does not give it, null when it gives something unreadable (-1 is "varies"). */
function perMillion(value: unknown): number | undefined | null {
  if (value === undefined || value === null) return undefined;
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? tidy(n * 1_000_000) : null;
}

/** The base prices, and each override over them: every condition counts, known or not, as that can only raise a price. */
function tiersOf(pricing: Json): Json[] | null {
  const overrides = pricing['overrides'] ?? [];
  if (!Array.isArray(overrides) || !overrides.every(isRecord)) return null;
  const given = (override: Json) => Object.fromEntries(Object.entries(override).filter(([, value]) => value !== null));
  return [pricing, ...overrides.map((override) => ({ ...pricing, ...given(override) }))];
}

const highest = (values: Array<number | undefined | null>) => Math.max(0, ...values.map((v) => v ?? 0));
// Anthropic's 5-minute cache write, the one the chat asks for
const CACHE_WRITE_FACTOR = 1.25;
export const filledCacheWrite = (input: number) => tidy(input * CACHE_WRITE_FACTOR);
const NO_PRICES: Prices = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** A list price, or why there is none. `guessed` names the prices the list did not give. */
export type Quote =
  | { prices: Prices; free: boolean; guessed: Array<'cacheRead' | 'cacheWrite'>; notes: string[] }
  | { prices: null; reason: string };

export function quote(id: string, list: OpenRouterModel[]): Quote {
  const no = (reason: string): Quote => ({ prices: null, reason });
  if (isAlias(id)) return no(`${id} is an alias: the model behind it can change and get dearer`);
  const found = isBatch(id) ? undefined : list.find((m) => m.id === id);
  if (!found) return no(`${id} is not on the list`);
  const pricing = found.pricing;
  const tiers = isRecord(pricing) ? tiersOf(pricing) : null;
  if (!isRecord(pricing) || !tiers) return no('its prices on the list cannot be read');
  if (Number(pricing['discount'] ?? 0) !== 0) return no('the list shows a discounted price, which may be below what you are charged');
  const fee = perMillion(pricing['request']);
  if (fee === null || (fee ?? 0) > 0) return no('the list adds a fee per request, which model.yaml cannot hold');

  const claude = id.startsWith('anthropic/');
  const guessed = new Set<'cacheRead' | 'cacheWrite'>();
  let tooLow = false;
  const rows: Prices[] = [];
  let listedCache = 0;
  for (const tier of tiers) {
    const input = perMillion(tier['prompt']);
    const output = perMillion(tier['completion']);
    const reasoning = perMillion(tier['internal_reasoning']);
    const read = perMillion(tier['input_cache_read']);
    const write = perMillion(tier['input_cache_write']);
    if (typeof input !== 'number' || typeof output !== 'number') return no('its input or output price is missing or cannot be read');
    if (reasoning === null) return no('its reasoning price cannot be read');
    if (write === null) return no('its cache write price cannot be read');
    listedCache = highest([listedCache, read, write]);
    // a cache read never costs more than input; a cache write can
    if (!read) guessed.add('cacheRead');
    // below the least a write can cost, the figure is not the whole price, so it is no better than none
    const usable = !!write && write >= (claude ? filledCacheWrite(input) : input);
    if (!usable) guessed.add('cacheWrite');
    if (!usable && write) tooLow = true;
    rows.push({
      input,
      output: highest([output, reasoning]),
      cacheRead: read || input,
      cacheWrite: usable ? write : filledCacheWrite(input),
    });
  }
  const top = (key: keyof Prices) => highest(rows.map((row) => row[key]));
  const prices: Prices = { input: top('input'), output: top('output'), cacheRead: top('cacheRead'), cacheWrite: top('cacheWrite') };

  if (id.endsWith(':free') && prices.input === 0 && prices.output === 0 && listedCache === 0) {
    return { prices: NO_PRICES, free: true, guessed: [], notes: ['a free model: every price is 0'] };
  }
  if (prices.input === 0 || prices.output === 0) return no('the list shows a price of 0, and only a ":free" OpenRouter model whose every price is 0 is taken as free');
  const [first] = rows as [Prices];
  const notes = [
    ...((Object.keys(prices) as Array<keyof Prices>).some((key) => prices[key] > first[key]) ? ['the list has dearer price tiers: the highest of every price is used'] : []),
    ...(guessed.has('cacheRead') ? ['a cache read price is not on the list: it is counted as input'] : []),
    ...(guessed.has('cacheWrite')
      ? [`${tooLow ? 'a cache write price on the list is below what a write can cost' : 'a cache write price is not on the list'}: ${CACHE_WRITE_FACTOR} x input is used there, so that it is not counted too low`]
      : []),
  ];
  return { prices, free: false, guessed: [...guessed], notes };
}

export const priceFor = (id: string, list: OpenRouterModel[]): Prices | null => quote(id, list).prices;

/** `quote` for a model.yaml entry: a direct provider is never free, whatever OpenRouter offers. */
export function quoteFor(provider: Provider, model: string, list: OpenRouterModel[]): Quote {
  const found = quote(toOpenRouterId(provider, model), list);
  if (found.prices && found.free && provider !== 'openrouter') return { prices: null, reason: `a free OpenRouter model says nothing about what ${provider} charges` };
  return found;
}

/** The dearest cache write the list shows for a model, over every tier; 0 when it shows none. */
export function listedCacheWrite(id: string, list: OpenRouterModel[]): number {
  const pricing = list.find((m) => m.id === id)?.pricing;
  return isRecord(pricing) ? highest((tiersOf(pricing) ?? [pricing]).map((tier) => perMillion(tier['input_cache_write']))) : 0;
}

/** max_price caps no cache price, so on OpenRouter a cache read is never counted below input. Returns `prices` itself when it holds. */
export const floorCacheRead = (provider: Provider, prices: Prices): Prices =>
  provider === 'openrouter' && prices.cacheRead < prices.input ? { ...prices, cacheRead: prices.input } : prices;

/** The highest of each price among the provider's models on the list: what an unknown model is assumed to cost at most. */
export function defaultPrice(provider: Provider, list: OpenRouterModel[]): Prices {
  const prefix = provider === 'openrouter' ? '' : `${provider}/`;
  const tiers = list
    .filter((m) => m.id.startsWith(prefix) && !isBatch(m.id))
    .flatMap((m) => (isRecord(m.pricing) ? (tiersOf(m.pricing) ?? [m.pricing]) : []));
  const top = (...keys: string[]) => highest(tiers.flatMap((tier) => keys.map((key) => perMillion(tier[key]))));
  const input = top('prompt');
  const output = top('completion', 'internal_reasoning');
  if (input === 0 || output === 0) throw new Error(`the list has no priced ${provider} model`);
  return {
    input,
    output,
    cacheRead: Math.max(input, top('input_cache_read')),
    cacheWrite: Math.max(filledCacheWrite(input), top('input_cache_write')),
  };
}

export const MODEL_FILE = 'content/assistant/model.yaml';
export const ROLES = ['chat', 'judge'] as const;
export type Role = (typeof ROLES)[number];
/** `effort` is the chat's: left out, the file's stays; null removes it. */
export type Entry = { provider: Provider; model: string; prices: Prices; effort?: Effort | null };

export const PRICE_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;
const LABELS: Record<keyof Prices, string> = { input: 'input', output: 'output', cacheRead: 'cache read', cacheWrite: 'cache write' };

export const describePrices = (prices: Prices) => `${PRICE_KEYS.map((key) => `${LABELS[key]} ${prices[key]}`).join(', ')} (USD per 1M tokens)`;

export function readModelFile(root: string): { text: string; config: ModelConfig } {
  const text = readFileSync(join(root, MODEL_FILE), 'utf8');
  const parsed = parseModelConfig(text);
  if (!parsed.ok) throw new Error(`${MODEL_FILE} is not valid, so nothing was changed. Fix it, or restore it from git:\n  ${parsed.problems.join('\n  ')}`);
  return { text, config: parsed.value };
}

/** The file's text with these entries, its comments kept. `effort` is for anthropic only, so another provider loses it. */
export function withEntries(text: string, entries: Partial<Record<Role, Entry>>): string {
  const doc = parseDocument(text);
  for (const role of ROLES) {
    const entry = entries[role];
    if (!entry) continue;
    doc.setIn([role, 'provider'], entry.provider);
    doc.setIn([role, 'model'], entry.model);
    if (role === 'chat') {
      if (entry.provider !== 'anthropic' || entry.effort === null) doc.deleteIn([role, 'effort']);
      else if (entry.effort !== undefined) doc.setIn([role, 'effort'], entry.effort);
    }
    for (const key of PRICE_KEYS) doc.setIn([role, 'prices', key], entry.prices[key]);
  }
  // no folding: a long comment or line stays one line
  return doc.toString({ lineWidth: 0 });
}

/** Replaces model.yaml in one rename, and only with a text the content validator accepts. */
export function saveModelFile(root: string, text: string): void {
  const parsed = parseModelConfig(text);
  if (!parsed.ok) throw new Error(`${MODEL_FILE} was not changed: the new text is not valid: ${parsed.problems.join('; ')}`);
  const file = join(root, MODEL_FILE);
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

export type Refresh = { written: boolean; lines: string[]; unresolved: Role[] };
export type RefreshOptions = {
  /** Asked once, after the changes are known, and only when there are some. */
  approve?: (lines: string[]) => boolean | Promise<boolean>;
  /** Take list prices that are below the file's. Without it no price ever goes down: the file may know of a dearer provider. */
  allowLower?: boolean;
};

const changeList = (keys: readonly (keyof Prices)[], from: Prices, to: Prices) => keys.map((key) => `${LABELS[key]} ${from[key]} -> ${to[key]}`).join(', ');

/** Takes today's list prices for both models and changes nothing else. A model it cannot price keeps what it has. */
export async function refreshPrices(root: string, list: OpenRouterModel[], { approve = () => true, allowLower = false }: RefreshOptions = {}): Promise<Refresh> {
  const { text, config } = readModelFile(root);
  const lines: string[] = [];
  const unresolved: Role[] = [];
  const entries: Partial<Record<Role, Entry>> = {};
  for (const role of ROLES) {
    const { provider, model, prices } = config[role];
    const label = `${role} (${provider} ${model})`;
    const found = quoteFor(provider, model, list);
    if (!found.prices) {
      unresolved.push(role);
      lines.push(`${label}: prices kept, because ${found.reason}`);
      continue;
    }
    const listed = { ...found.prices };
    // a guess never lowers a price that is already there, even with allowLower
    for (const key of found.guessed) listed[key] = Math.max(listed[key], prices[key]);
    const target = floorCacheRead(provider, listed);
    const lower = PRICE_KEYS.filter((key) => target[key] < prices[key]);
    const higher = { ...target };
    for (const key of lower) higher[key] = prices[key];
    const next = allowLower ? target : floorCacheRead(provider, higher);
    const changed = PRICE_KEYS.filter((key) => next[key] !== prices[key]);
    if (changed.length === 0) lines.push(`${label}: prices unchanged`);
    else {
      entries[role] = { provider, model, prices: next };
      lines.push(`${label}: ${changeList(changed, prices, next)}`, ...found.notes.map((note) => `  note: ${note}`));
    }
    if (lower.length === 0) continue;
    lines.push(
      allowLower
        ? `  WARNING: lowered, as --allow-lower says: ${changeList(lower, prices, target)}. If the old price was right, the spend cap now stops too late.`
        : `  kept, because the list is lower: ${changeList(lower, prices, target)}. The file may hold a dearer tier or provider. Only if the list is right, add --allow-lower to take these (--yes alone never lowers a price).`,
    );
  }
  if (Object.keys(entries).length === 0 || !(await approve(lines))) return { written: false, lines, unresolved };
  saveModelFile(root, withEntries(text, entries));
  return { written: true, lines, unresolved };
}
