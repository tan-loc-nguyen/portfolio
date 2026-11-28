import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseModelConfig } from '@portfolio/content-tools/model';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultPrice, listModels, MODEL_FILE, openrouterList, priceFor, quote, refreshPrices, saveModelFile, toOpenRouterId, withEntries } from './prices';
import { fakeFetch, FIXTURE_LIST as LIST, MODEL_YAML, removeTempRoots, tempRoot } from './testkit';

afterEach(removeTempRoots);

const SONNET = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };
const OPUS = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
const model = (pricing: Record<string, unknown>, id = 'vendor/x') => [{ id, pricing }];
const base = { prompt: '0.000002', completion: '0.00001', input_cache_read: '0.0000001', input_cache_write: '0.0000025' };

describe('toOpenRouterId', () => {
  it('maps claude-sonnet-5-5', () => {
    expect(toOpenRouterId('anthropic', 'claude-sonnet-5-5')).toBe('anthropic/claude-sonnet-5.5');
  });

  it.each([
    ['anthropic', 'claude-sonnet-5', 'anthropic/claude-sonnet-5'],
    ['anthropic', 'claude-3-5-haiku', 'anthropic/claude-3.5-haiku'],
    // only the last pair, and never part of a date
    ['anthropic', 'claude-haiku-4-5-20251001', 'anthropic/claude-haiku-4.5-20251001'],
    ['anthropic', 'claude-1-2-x-3-4', 'anthropic/claude-1-2-x-3.4'],
    ['openai', 'gpt-5-5', 'openai/gpt-5-5'],
    ['openrouter', 'vendor/model-5-5:free', 'vendor/model-5-5:free'],
  ] as const)('%s %s -> %s', (provider, id, mapped) => {
    expect(toOpenRouterId(provider, id)).toBe(mapped);
  });
});

describe('priceFor', () => {
  it('turns per-token strings into USD per 1M tokens', () => {
    expect(priceFor('anthropic/claude-sonnet-5.5', LIST)).toEqual(SONNET);
    expect(priceFor('anthropic/claude-opus-5.5', LIST)).toEqual(OPUS);
  });

  it('uses the higher override tier', () => {
    // claude-haiku-5-5 costs 5x above 100,000 prompt tokens
    expect(priceFor('anthropic/claude-haiku-5.5', LIST)).toEqual({ input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 });
  });

  it('takes the highest of each price on its own, over the base and every override', () => {
    const overrides = [
      { min_prompt_tokens: 100000, prompt: '0.000009', completion: '0.000001' },
      { min_prompt_tokens: 200000, prompt: '0.000003', completion: '0.00004', input_cache_read: '0.000008' },
      // a condition this code does not know can only raise the price here
      { some_new_condition: true, input_cache_write: '0.00002' },
    ];
    expect(priceFor('vendor/x', model({ ...base, overrides }))).toEqual({ input: 9, output: 40, cacheRead: 8, cacheWrite: 20 });
    // an override that is cheaper never lowers anything, and its 0 cache read counts as its own input (1), not as free
    expect(priceFor('vendor/x', model({ ...base, overrides: [{ utc_start: 0, utc_end: 600, prompt: '0.000001', completion: '0.000001', input_cache_read: '0', input_cache_write: '0' }] }))).toEqual({ ...SONNET, cacheRead: 1 });
  });

  it('does not believe a cache write below what a write can cost: 1.25 x input, as a guess, and says so', () => {
    // a lower figure may be a surcharge on top of input, so input alone could be too little
    const q = quote('vendor/x', model({ ...base, input_cache_write: '0.0000001' }));
    expect(q.prices).toEqual({ ...SONNET, cacheWrite: 2.5 });
    expect(q.prices && q.guessed).toEqual(['cacheWrite']);
    expect(q.prices && q.notes.join(' ')).toMatch(/below what a write can cost/);
    // the override raises the input alone: its cache write inherits the base 2.5, which is below it
    expect(priceFor('vendor/x', model({ ...base, overrides: [{ min_prompt_tokens: 1, prompt: '0.000009' }] }))?.cacheWrite).toBe(11.25);
    // equal to input is believed (no extra charge), except for Anthropic, whose writes cost 1.25x
    expect(priceFor('vendor/x', model({ ...base, input_cache_write: '0.000002' }))?.cacheWrite).toBe(2);
    expect(priceFor('anthropic/x', model({ ...base, input_cache_write: '0.000002' }, 'anthropic/x'))?.cacheWrite).toBe(2.5);
  });

  it.each([undefined, null, '0'])('a cache write the list leaves at %j is 1.25 x input, never cheaper', (write) => {
    const q = quote('openai/x', model({ ...base, input_cache_write: write }, 'openai/x'));
    expect(q.prices).toEqual({ ...SONNET, cacheWrite: 2.5 });
    expect(q.prices && q.guessed).toEqual(['cacheWrite']);
    expect(q.prices && q.notes.join(' ')).toContain('1.25');
  });

  it.each([undefined, null, '0', 'abc', '', '-1'])('a cache read the list gives as %j counts as input', (read) => {
    const q = quote('vendor/x', model({ ...base, input_cache_read: read }));
    expect(q.prices).toEqual({ ...SONNET, cacheRead: 2 });
    expect(q.prices && q.guessed).toEqual(['cacheRead']);
  });

  it('counts a tier without its own cache prices at that tier input', () => {
    const pricing = { prompt: '0.000002', completion: '0.00001', overrides: [{ min_prompt_tokens: 100000, input_cache_read: '0.0000001', input_cache_write: '0.000003' }] };
    expect(priceFor('vendor/x', model(pricing))).toEqual({ input: 2, output: 10, cacheRead: 2, cacheWrite: 3 });
  });

  it('counts reasoning that is dearer than the other output', () => {
    expect(priceFor('vendor/x', model({ ...base, internal_reasoning: '0.00003' }))?.output).toBe(30);
    expect(priceFor('vendor/x', model({ ...base, internal_reasoning: '0' }))?.output).toBe(10);
  });

  it.each([
    ['a missing input price', { ...base, prompt: undefined }],
    ['a missing output price', { ...base, completion: undefined }],
    ['an input price that is not a number', { ...base, prompt: 'free' }],
    ['an empty output price', { ...base, completion: '' }],
    ['a negative price', { ...base, completion: '-1' }],
    ['a zero input price', { ...base, prompt: '0' }],
    ['a zero output price', { ...base, completion: '0' }],
    ['an unreadable cache write', { ...base, input_cache_write: 'varies' }],
    ['an unreadable reasoning price', { ...base, internal_reasoning: '-1' }],
    ['overrides that are not a list', { ...base, overrides: {} }],
    ['an override that is not an object', { ...base, overrides: ['x'] }],
    ['an unreadable price in an override', { ...base, overrides: [{ min_prompt_tokens: 1, prompt: '?' }] }],
    ['a fee per request', { ...base, request: '0.01' }],
    ['an unreadable fee per request', { ...base, request: '-1' }],
    ['a discount', { ...base, discount: 0.5 }],
  ])('gives no price for %s', (_what, pricing) => {
    expect(priceFor('vendor/x', model(pricing as Record<string, unknown>))).toBeNull();
    const q = quote('vendor/x', model(pricing as Record<string, unknown>));
    expect(q.prices ? '' : q.reason).not.toBe('');
  });

  it('a request fee or a discount of zero changes nothing', () => {
    expect(priceFor('vendor/x', model({ ...base, request: '0', discount: 0 }))).toEqual(SONNET);
  });

  it('gives no price for a "~" alias, whose model can change and get dearer', () => {
    const q = quote('~anthropic/claude-sonnet-latest', model(base, '~anthropic/claude-sonnet-latest'));
    expect(q.prices ? '' : q.reason).toMatch(/alias/);
  });

  it('ignores batch variants', () => {
    expect(priceFor('anthropic/claude-sonnet-5.5', LIST)).toEqual(SONNET);
    expect(priceFor('anthropic/claude-sonnet-5.5:batch', LIST)).toBeNull();
    expect(priceFor('anthropic/claude-monster', LIST)).toBeNull();
    expect(defaultPrice('anthropic', LIST)).toEqual({ input: 4, output: 20, cacheRead: 4, cacheWrite: 5 });
  });

  it('zero is a price only for a ":free" id whose every price is zero', () => {
    expect(priceFor('vendor/model-a:free', LIST)).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    expect(priceFor('vendor/shows-zero', LIST)).toBeNull();
    expect(priceFor('vendor/x:free', model({ ...base, prompt: '0' }, 'vendor/x:free'))).toBeNull();
    expect(priceFor('vendor/x:free', model({ prompt: '0', completion: '0', overrides: [{ min_prompt_tokens: 1, prompt: '0.000001' }] }, 'vendor/x:free'))).toBeNull();
    expect(priceFor('vendor/x:free', model({ prompt: '0', completion: '0', input_cache_write: '0.000001' }, 'vendor/x:free'))).toBeNull();
  });
});

describe('defaultPrice', () => {
  it('no match falls back to the provider maximum', () => {
    expect(priceFor(toOpenRouterId('anthropic', 'claude-brand-new-9-9'), LIST)).toBeNull();
    expect(defaultPrice('anthropic', LIST)).toEqual({ input: 4, output: 20, cacheRead: 4, cacheWrite: 5 });
    // the cache write is never below 1.25x the dearest input, listed or not
    expect(defaultPrice('openai', LIST)).toEqual({ input: 20, output: 80, cacheRead: 20, cacheWrite: 25 });
  });

  it('is the highest of each price, counting overrides and models that have no usable price of their own', () => {
    const list = [
      { id: 'openai/a', pricing: { prompt: '0.000001', completion: '0.000002', overrides: [{ min_prompt_tokens: 5, prompt: '0.000007' }] } },
      { id: 'openai/b', pricing: { prompt: 'varies', completion: '0.00009', request: '1', input_cache_write: '0.00004' } },
      { id: 'other/c', pricing: { prompt: '1', completion: '1' } },
    ];
    expect(defaultPrice('openai', list)).toEqual({ input: 7, output: 90, cacheRead: 7, cacheWrite: 40 });
  });

  it('openrouter takes the maximum of the whole list', () => {
    expect(defaultPrice('openrouter', LIST)).toEqual({ input: 20, output: 80, cacheRead: 20, cacheWrite: 25 });
  });

  it('throws rather than giving a price of zero', () => {
    expect(() => defaultPrice('anthropic', [])).toThrow(/no priced anthropic model/);
  });
});

describe('listModels', () => {
  const ids = (...names: string[]) => ({ data: names.map((id) => ({ id })) });

  it.each([
    ['anthropic', 'https://api.anthropic.com/v1/models?limit=1000', { authorization: 'Bearer sk-test', 'anthropic-version': '2026-10-21' }],
    ['openai', 'https://api.openai.com/v1/models', { authorization: 'Bearer sk-test' }],
    ['openrouter', 'https://openrouter.ai/api/v1/models', {}],
  ] as const)('%s: one host, only its own header, and no redirect is followed', async (provider, url, headers) => {
    const net = fakeFetch(() => ids('m-1'));
    expect(await listModels(provider, 'sk-test', net.fetch)).toEqual(['m-1']);
    expect(net.calls.map((c) => c.url)).toEqual([url]);
    expect(net.calls[0]?.headers).toEqual(headers);
    expect(net.calls[0]?.init.redirect).toBe('error');
    expect(net.calls[0]?.init.method ?? 'GET').toBe('GET');
  });

  it('the OpenRouter list is fetched without any key', async () => {
    const net = fakeFetch(() => ids('a/b', 'a/b:batch'));
    expect((await openrouterList(net.fetch)).map((m) => m.id)).toEqual(['a/b', 'a/b:batch']);
    expect(net.calls[0]?.headers).toEqual({});
    // and neither a batch variant nor a "~" alias is offered
    const listing = fakeFetch(() => ids('a/b', 'a/b:batch', '~a/b-latest'));
    expect(await listModels('openrouter', 'sk-never-sent', listing.fetch)).toEqual(['a/b']);
    expect(listing.calls.map((c) => c.headers)).toEqual([{}]);
    expect(JSON.stringify([...net.calls, ...listing.calls])).not.toContain('sk-never-sent');
  });

  it('follows the Anthropic pages on the same host', async () => {
    const net = fakeFetch((url) => (url.includes('after_id') ? { data: [{ id: 'b' }], has_more: false } : { data: [{ id: 'a' }], has_more: true, last_id: 'a b' }));
    expect(await listModels('anthropic', 'sk-test', net.fetch)).toEqual(['a', 'b']);
    expect(net.calls[1]?.url).toBe('https://api.anthropic.com/v1/models?limit=1000&after_id=a%20b');
  });

  it('stops following pages that never end', async () => {
    const net = fakeFetch(() => ({ data: [{ id: 'a' }], has_more: true, last_id: 'a' }));
    await expect(listModels('anthropic', 'sk-test', net.fetch)).rejects.toThrow(/pages/);
    expect(net.calls.length).toBeLessThanOrEqual(20);
  });

  it('drops ids that could not be typed or would write to the terminal', async () => {
    const net = fakeFetch(() => ({ data: [{ id: 'good' }, { id: 'two words' }, { id: '\u001b[2Jx' }, { id: 4 }, null] }));
    expect(await listModels('openai', 'sk-test', net.fetch)).toEqual(['good']);
  });

  it.each(['anthropic', 'openai'] as const)('%s: no failure ever repeats the key, the reply or the cause', async (provider) => {
    const failures: Array<typeof fetch> = [
      async () => new Response('Incorrect API key provided: sk-SENT***NEL', { status: 401 }),
      async () => {
        throw new TypeError('Headers.append: "Bearer sk-SENTINEL" is an invalid header value');
      },
      async () => new Response('sk-SENTINEL is not JSON'),
      async () => Response.json({ nope: 'sk-SENTINEL' }),
    ];
    for (const failing of failures) {
      const error = await listModels(provider, 'sk-SENTINEL', failing).then(
        () => null,
        (e: Error) => e,
      );
      expect(error).toBeInstanceOf(Error);
      expect(`${error?.message} ${error?.stack} ${String(error?.cause)}`).not.toMatch(/SENT/);
    }
  });

  it('a key with a line break or a space is refused before any request', async () => {
    const net = fakeFetch(() => ids('m'));
    await expect(listModels('openai', 'sk-a\nsk-SENTINEL', net.fetch)).rejects.toThrow(/key/);
    await expect(listModels('anthropic', '', net.fetch)).rejects.toThrow(/key/);
    expect(net.calls).toEqual([]);
  });
});

/** A temp root with its own model.yaml: a forker's real one never decides these tests. */
function rootWith(text = MODEL_YAML): { root: string; read: () => string } {
  const root = tempRoot();
  mkdirSync(join(root, 'content/assistant'), { recursive: true });
  writeFileSync(join(root, MODEL_FILE), text);
  return { root, read: () => readFileSync(join(root, MODEL_FILE), 'utf8') };
}

describe('writing model.yaml', () => {
  const entry = { provider: 'openai' as const, model: 'gpt-test', prices: { input: 3, output: 12, cacheRead: 0.3, cacheWrite: 3.75 } };

  it('model.yaml written validates with the content validator', () => {
    const { root, read } = rootWith();
    saveModelFile(root, withEntries(MODEL_YAML, { chat: entry, judge: { ...entry, provider: 'openrouter', model: 'vendor/model-a:free', prices: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } } }));
    const parsed = parseModelConfig(read());
    expect(parsed).toMatchObject({ ok: true, value: { chat: entry, judge: { provider: 'openrouter', model: 'vendor/model-a:free' } } });
  });

  it('writing the values it already holds changes not one byte', () => {
    const config = parseModelConfig(MODEL_YAML);
    if (!config.ok) throw new Error('the sample must be valid');
    expect(withEntries(MODEL_YAML, config.value)).toBe(MODEL_YAML);
  });

  it('keeps every comment, and effort when the chat stays on anthropic', () => {
    const text = withEntries(MODEL_YAML, { chat: { provider: 'anthropic', model: 'claude-opus-5-5', prices: OPUS } });
    expect(text).toBe(
      MODEL_YAML.replace('model: claude-sonnet-5-5', 'model: claude-opus-5-5').replace(
        'prices: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }',
        'prices: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }',
      ),
    );
  });

  it('removes effort when told to, sets it when given, and otherwise leaves it', () => {
    const chat = { provider: 'anthropic' as const, model: 'claude-opus-5-5', prices: OPUS };
    expect(withEntries(MODEL_YAML, { chat: { ...chat, effort: null } })).not.toMatch(/^\s+effort:/m);
    expect(parseModelConfig(withEntries(MODEL_YAML, { chat: { ...chat, effort: 'high' } }))).toMatchObject({ value: { chat: { effort: 'high' } } });
    expect(parseModelConfig(withEntries(MODEL_YAML, { chat }))).toMatchObject({ value: { chat: { effort: 'low' } } });
    const none = MODEL_YAML.replace(/^ {2}effort: .*\n/m, '');
    expect(parseModelConfig(withEntries(none, { chat: { ...chat, effort: 'medium' } }))).toMatchObject({ value: { chat: { effort: 'medium' } } });
  });

  it('drops effort for another provider, and keeps the other comments', () => {
    const text = withEntries(MODEL_YAML, { chat: entry });
    expect(text).not.toMatch(/^\s+effort:/m);
    for (const comment of ['# The chat model and the eval judge.', '# prices: USD per 1M tokens', '# anthropic | openai | openrouter', '# chosen from eval runs', '# the judge line comment']) expect(text).toContain(comment);
    expect(parseModelConfig(text).ok).toBe(true);
  });

  it('quotes an id that YAML would read as something else, and writes tiny prices readably', () => {
    for (const id of ['true', '123', 'null', '~vendor/model-latest', 'vendor/model:free', '[x]', '*x', '&x', '!x', '#x']) {
      const parsed = parseModelConfig(withEntries(MODEL_YAML, { judge: { provider: 'openrouter', model: id, prices: { input: 0.00000008, output: 1, cacheRead: 0, cacheWrite: 0.1 } } }));
      expect(parsed).toMatchObject({ ok: true, value: { judge: { model: id, prices: { input: 0.00000008 } } } });
    }
  });

  it('adds a cache read the file left out', () => {
    const without = MODEL_YAML.replace('cacheRead: 0.1, ', '');
    const text = withEntries(without, { chat: { provider: 'anthropic', model: 'claude-sonnet-5-5', prices: SONNET } });
    expect(parseModelConfig(text)).toMatchObject({ ok: true, value: { chat: { prices: SONNET } } });
  });

  it.each([
    ['a negative price', withEntries(MODEL_YAML, { chat: { ...entry, prices: { ...entry.prices, input: -1 } } })],
    ['a model id with a space', MODEL_YAML.replace('model: claude-opus-5-5', 'model: two words')],
    ['no YAML at all', 'chat: ['],
  ])('an invalid result (%s) leaves the old file untouched, with no temp file behind', (_what, bad) => {
    const { root, read } = rootWith();
    expect(() => saveModelFile(root, bad)).toThrow(/was not changed/);
    expect(read()).toBe(MODEL_YAML);
    expect(readdirSync(join(root, 'content/assistant'))).toEqual(['model.yaml']);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a write that fails leaves the old file whole', () => {
    const { root, read } = rootWith();
    const dir = join(root, 'content/assistant');
    chmodSync(dir, 0o500);
    try {
      expect(() => saveModelFile(root, withEntries(MODEL_YAML, { chat: entry }))).toThrow();
    } finally {
      chmodSync(dir, 0o700);
    }
    expect(read()).toBe(MODEL_YAML);
  });
});

describe('refreshPrices', () => {
  const CHAT = 'input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5';
  const withChat = (prices: string) => MODEL_YAML.replace(CHAT, prices);
  // every price below the list's, so every change is a raise
  const stale = withChat('input: 1, output: 9, cacheRead: 0.05, cacheWrite: 1.25');
  // output dearer than the list, the rest below it
  const mixed = withChat('input: 1, output: 30, cacheRead: 0.05, cacheWrite: 1.25');

  it('refresh keeps the model and changes only prices', async () => {
    const { root, read } = rootWith(stale);
    const result = await refreshPrices(root, LIST);
    // the whole text: only the four numbers of the chat differ from what was there
    expect(read()).toBe(MODEL_YAML);
    expect(result).toMatchObject({ written: true, unresolved: [] });
    expect(result.lines.join('\n')).toMatch(/chat .*input 1 -> 2.*output 9 -> 10/);
    expect(result.lines.join('\n')).not.toContain('--allow-lower');
  });

  it('by default writes the higher of file and list for each price, and prints what the list would lower', async () => {
    const { root, read } = rootWith(mixed);
    const result = await refreshPrices(root, LIST);
    expect(read()).toBe(withChat('input: 2, output: 30, cacheRead: 0.1, cacheWrite: 2.5'));
    expect(result.lines.join('\n')).toMatch(/kept, because the list is lower: output 30 -> 10.*--allow-lower/);
    expect(result.lines.join('\n')).not.toMatch(/output 30 -> 10, cache/);
  });

  it('keeps hand-set prices that are all above the list, writing nothing', async () => {
    // the reviewed case: the dearer upstream's 0.35/0.95 became the list's 0.05/0.25
    const list = [...LIST, { id: 'openai/gpt-oss-120b', pricing: { prompt: '0.00000005', completion: '0.00000025' } }];
    const mine = withEntries(MODEL_YAML, { chat: { provider: 'openrouter', model: 'openai/gpt-oss-120b', prices: { input: 0.35, output: 0.95, cacheRead: 0.35, cacheWrite: 0.45 } } });
    const { root, read } = rootWith(mine);
    const result = await refreshPrices(root, list);
    expect(read()).toBe(mine);
    expect(result.written).toBe(false);
    expect(result.lines.join('\n')).toMatch(/prices unchanged[\s\S]*the list is lower: input 0\.35 -> 0\.05, output 0\.95 -> 0\.25/);
  });

  it('lowers only with allowLower, and warns', async () => {
    const { root, read } = rootWith(mixed);
    const result = await refreshPrices(root, LIST, { allowLower: true });
    expect(read()).toBe(MODEL_YAML);
    expect(result.lines.join('\n')).toMatch(/WARNING: lowered.*output 30 -> 10.*too late/);
  });

  it('writes nothing when the prices are already the list prices', async () => {
    const { root, read } = rootWith();
    const approve = () => {
      throw new Error('nothing to approve');
    };
    expect(await refreshPrices(root, LIST, { approve })).toMatchObject({ written: false, unresolved: [] });
    expect(read()).toBe(MODEL_YAML);
  });

  it('shows the changes before asking, and writes nothing on a no', async () => {
    const { root, read } = rootWith(stale);
    const shown: string[][] = [];
    const result = await refreshPrices(root, LIST, {
      approve: (lines) => {
        shown.push(lines);
        return false;
      },
    });
    expect(shown[0]?.join('\n')).toContain('input 1 -> 2');
    expect(result.written).toBe(false);
    expect(read()).toBe(stale);
  });

  it('keeps the prices of a model it cannot price, and refreshes the other', async () => {
    const unlisted = stale.replace('model: claude-opus-5-5', 'model: claude-unlisted-9');
    const { root, read } = rootWith(unlisted);
    const result = await refreshPrices(root, LIST);
    expect(result).toMatchObject({ written: true, unresolved: ['judge'] });
    expect(read()).toBe(MODEL_YAML.replace('model: claude-opus-5-5', 'model: claude-unlisted-9'));
  });

  it('never lowers a price on the strength of a guess, even with allowLower', async () => {
    const mine = withEntries(MODEL_YAML, { chat: { provider: 'openai', model: 'gpt-test', prices: { input: 1, output: 1, cacheRead: 0.3, cacheWrite: 6 } } });
    const { root, read } = rootWith(mine);
    await refreshPrices(root, LIST, { allowLower: true });
    // the list has no cache write for this model: the 6 that was there stays, above 1.25 x 3
    expect(parseModelConfig(read())).toMatchObject({ value: { chat: { prices: { input: 3, output: 12, cacheRead: 0.3, cacheWrite: 6 } } } });
  });

  it.each([false, true])('writes an OpenRouter cache read of at least input (allowLower %s)', async (allowLower) => {
    const mine = withEntries(MODEL_YAML, { chat: { provider: 'openrouter', model: 'anthropic/claude-sonnet-5.5', prices: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } } });
    const { root, read } = rootWith(mine);
    await refreshPrices(root, LIST, { allowLower });
    expect(parseModelConfig(read())).toMatchObject({ value: { chat: { prices: { input: 2, output: 10, cacheRead: 2, cacheWrite: 2.5 } } } });
  });

  it('a direct provider never becomes free because OpenRouter has a free variant', async () => {
    const free = withEntries(MODEL_YAML, { chat: { provider: 'openai', model: 'gpt-test:free', prices: { input: 3, output: 12, cacheRead: 3, cacheWrite: 3 } } });
    const { root, read } = rootWith(free);
    const result = await refreshPrices(root, [...LIST, { id: 'openai/gpt-test:free', pricing: { prompt: '0', completion: '0' } }], { allowLower: true });
    expect(result.unresolved).toContain('chat');
    expect(read()).toBe(free);
  });

  it('refuses an invalid file', async () => {
    const { root, read } = rootWith('chat: nope\n');
    await expect(refreshPrices(root, LIST)).rejects.toThrow(/model\.yaml/);
    expect(read()).toBe('chat: nope\n');
  });
});
