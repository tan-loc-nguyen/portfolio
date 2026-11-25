// The OpenRouter adapter over hand-written Chat Completions streams (no recording yet: that is a paid call).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { costUsd } from '../../pricing';
import { adapters, config, fakeFetch, fixture, frames, input, partsOf, runTurn, sse, textOf } from './testkit';

const answer = 'Alex works at Acme as a Senior Software Engineer. Alex led the Wishlists migration. Alex\'s email is alex@example.com.';
const provider = (respond: () => Response) => {
  const fake = fakeFetch(respond);
  return { fake, adapter: adapters.openrouter(fake.fetch) };
};
const usage = { input_tokens: 200, output_tokens: 60, cache_read_input_tokens: 1800, cache_creation_input_tokens: 100 };
const computed = costUsd(config('openrouter').prices, usage);

/** The fixture with the final chunk's usage fields replaced (`undefined` removes one). */
const withUsage = (over: Record<string, unknown>) =>
  fixture('openrouter-cited.sse')
    .split('\n')
    .map((line) => {
      if (!line.startsWith('data: {') || !line.includes('"usage":{')) return line;
      const chunk = JSON.parse(line.slice(6)) as { usage: Record<string, unknown> };
      return `data: ${JSON.stringify({ ...chunk, usage: { ...chunk.usage, ...over } })}`;
    })
    .join('\n');

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('fetch', () => {
    throw new Error('a real network call');
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('openrouter adapter', () => {
  it('openrouter stream uses reported cost when present', async () => {
    for (const size of [undefined, 1, 41]) {
      const { adapter } = provider(() => sse(fixture('openrouter-cited.sse'), size === undefined ? {} : { size }));
      const { events, result } = await runTurn(adapter, input('openrouter'));
      expect(textOf(events)).toBe(answer);
      expect(events.filter((e) => e.type === 'citation').map((e) => (e.type === 'citation' ? [e.n, e.slug, e.citedText] : []))).toEqual([
        [1, 'experience-acme', 'Senior Software Engineer, Acme'],
        [1, 'experience-acme', 'Senior Software Engineer, Acme'],
        [2, 'profile', 'Profile'],
      ]);
      expect(events.filter((e) => e.type === 'handoff')).toEqual([{ type: 'handoff', reason: 'judgement' }]);
      expect(result.usage).toEqual(usage);
      expect(result).toMatchObject({ complete: true, usageFinal: true, rejectedBeforeStream: false, citations: 2 });
      expect(result.costUsd).toBe(0.00123);
    }
  });

  it('asks for the usage and cost in the one request it sends', async () => {
    // current docs: usage and cost need no OpenRouter field; the client asks with stream_options

    const { fake, adapter } = provider(() => sse(fixture('openrouter-cited.sse')));
    await partsOf(adapter, input('openrouter'));
    expect(fake.sent).toHaveLength(1);
    const { url, body } = fake.sent[0]!;
    expect(url).toBe('http://127.0.0.1:1/api/v1/chat/completions');
    expect(body).toMatchObject({ model: 'openai/gpt-test', stream: true, stream_options: { include_usage: true }, max_tokens: 4096 });
    expect(body.store).toBeUndefined();
    expect(body.tools).toEqual([expect.objectContaining({ type: 'function', function: expect.objectContaining({ name: 'offer_handoff' }) })]);
    expect(body.models).toBeUndefined();
    expect(JSON.stringify(body.messages)).toContain('<document slug=\\"profile\\" type=\\"profile\\">');
  });

  it('only upstreams that do not collect data and are within the configured prices may serve, and requestText prices the body with it', async () => {
    const { fake, adapter } = provider(() => sse(fixture('openrouter-cited.sse')));
    await partsOf(adapter, input('openrouter'));
    // USD per 1M tokens, as strings: ProviderPreferences.max_price in https://openrouter.ai/openapi.json
    const sent = { data_collection: 'deny', max_price: { prompt: '2', completion: '10' } };
    expect(fake.sent[0]!.body.provider).toEqual(sent);
    expect(adapter.requestText(input('openrouter'))).toContain(JSON.stringify(sent));
  });

  it.each([
    [0.35, 0.95, '0.35', '0.95'],
    [100, 1000, '100', '1000'],
    [0, 0, '0', '0'],
    // never in exponent form
    [0.00000008, 0.125, '0.00000008', '0.125'],
  ])('max_price is the configured input %d and output %d as plain decimals', async (inputPrice, outputPrice, prompt, completion) => {
    const { fake, adapter } = provider(() => sse(fixture('openrouter-cited.sse')));
    await partsOf(adapter, input('openrouter', { config: { ...config('openrouter'), prices: { input: inputPrice, output: outputPrice, cacheRead: 99, cacheWrite: 99 } } }));
    expect((fake.sent[0]!.body.provider as { max_price: unknown }).max_price).toEqual({ prompt, completion });
  });

  // OpenRouter documents 503 for "no provider meets your routing requirements"; 404 is its other not-found refusal
  it.each([
    [503, 'http_503.check_openrouter_max_price'],
    [404, 'http_404.check_openrouter_max_price'],
    [401, 'http_401'],
    [429, 'http_429'],
  ])('a %i refusal is logged as %s, with nothing of the request or the reply, and bills nothing', async (status, kind) => {
    const logged: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => void logged.push(line));
    const { result } = await runTurn(provider(() => new Response('{"error":{"message":"reply-text-9917"}}', { status })).adapter, input('openrouter'));
    expect(result).toMatchObject({ complete: false, rejectedBeforeStream: true });
    expect(logged.map((line) => JSON.parse(line) as unknown)).toEqual([{ event: 'chat.model_error', step: 'stream', kind }]);
  });

  // the AI SDK picks parameter names and the system role from the model id; OpenRouter's ids must never change them
  it.each(['openai/gpt-5.5', 'openai/o3', 'openai/gpt-5.5-2026-01-01', 'anthropic/claude-sonnet-5.5', 'deepseek/deepseek-r1:free'])('%s gets max_tokens, the system role and no reasoning field', async (model) => {
    const { fake, adapter } = provider(() => sse(fixture('openrouter-cited.sse')));
    await partsOf(adapter, input('openrouter', { config: { ...config('openrouter'), model } }));
    const { body } = fake.sent[0]!;
    expect(body).toMatchObject({ model, max_tokens: 4096 });
    expect((body.messages as { role: string }[])[0]!.role).toBe('system');
    for (const key of ['max_completion_tokens', 'reasoning_effort', 'temperature', 'tool_choice', 'models']) expect(body[key], key).toBeUndefined();
  });

  it('reasoning deltas are never shown, and the answer after them is', async () => {
    const stream = frames(
      { id: 'g', choices: [{ index: 0, delta: { role: 'assistant', content: '', reasoning: 'private thought' }, finish_reason: null }] },
      { id: 'g', choices: [{ index: 0, delta: { content: '', reasoning: 'more thought' }, finish_reason: null }] },
      { id: 'g', choices: [{ index: 0, delta: { content: 'Alex.' }, finish_reason: 'stop' }] },
    );
    const parts = await partsOf(provider(() => sse(stream, { size: 11 })).adapter, input('openrouter'));
    expect(textOf(parts)).toBe('Alex.');
    expect(JSON.stringify(parts)).not.toContain('thought');
    expect(parts.filter((p) => p.type === 'activity').length).toBeGreaterThanOrEqual(2);
  });

  it.each([
    ['no cost', { cost: undefined }],
    ['a null cost', { cost: null }],
    ['a text cost', { cost: '0.00001' }],
    ['a negative cost', { cost: -1 }],
    ['a zero cost', { cost: 0 }],
    ['the owner’s own key and no upstream cost: `cost` is only the fee', { is_byok: true, cost: 0.00001, cost_details: {} }],
    ['the owner’s own key and a zero upstream cost', { is_byok: true, cost: 0.00001, cost_details: { upstream_inference_cost: 0 } }],
    ['an unreadable upstream cost', { is_byok: true, cost_details: { upstream_inference_cost: -4 } }],
    // without a plain is_byok nobody knows whether `cost` is the whole charge
    ['no is_byok', { is_byok: undefined, cost: 0.00001, cost_details: {} }],
    ['no is_byok, with an upstream cost', { is_byok: undefined, cost: 0.001, cost_details: { upstream_inference_cost: 0.001 } }],
    ['a null is_byok', { is_byok: null, cost: 0.00001 }],
    ['a text is_byok', { is_byok: 'false', cost: 0.00001 }],
    ['a numeric is_byok', { is_byok: 0, cost: 0.00001 }],
  ])('%s: the turn settles at the configured prices', async (_name, over) => {
    const { result } = await runTurn(provider(() => sse(withUsage(over))).adapter, input('openrouter'));
    expect(result.usageFinal).toBe(true);
    expect(result.costUsd).toBeCloseTo(computed, 12);
  });

  it.each([
    ['the owner’s own key adds what the provider charges to the fee', { is_byok: true, cost: 0.00005, cost_details: { upstream_inference_cost: 0.001 } }, 0.00105],
    ['a waived fee still counts the upstream cost', { is_byok: true, cost: 0, cost_details: { upstream_inference_cost: 0.001 } }, 0.001],
    ['on OpenRouter credits `cost` is the whole charge', { is_byok: false, cost: 0.001, cost_details: { upstream_inference_cost: 0.0009 } }, 0.001],
  ])('%s', async (_name, over, expected) => {
    const { result } = await runTurn(provider(() => sse(withUsage(over))).adapter, input('openrouter'));
    expect(result.costUsd).toBeCloseTo(expected, 12);
  });

  const chunk = (delta: unknown, finish: string | null = null, over: Record<string, unknown> = {}) => ({ id: 'gen-1', model: 'openai/gpt-test', choices: [{ index: 0, delta, finish_reason: finish }], ...over });
  const finalUsage = { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105, cost: 0.0001, is_byok: false };

  it('usage sent before any finish_reason is not final', async () => {
    const { result } = await runTurn(provider(() => sse(frames(chunk({ content: 'Alex.' }, null, { usage: finalUsage })), { cut: true })).adapter, input('openrouter'));
    expect(result).toMatchObject({ complete: false, usageFinal: false });
  });

  it('usage after finish_reason stays final when the connection is then cut', async () => {
    const { result } = await runTurn(provider(() => sse(frames(chunk({ content: 'Alex.' }, 'stop', { usage: finalUsage })), { cut: true })).adapter, input('openrouter'));
    expect(result).toMatchObject({ complete: false, usageFinal: true, costUsd: 0.0001 });
  });

  it.each([
    ['prompt tokens that do not hold the cached ones', { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, prompt_tokens_details: { cached_tokens: 90 } }],
    ['no prompt tokens', { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, cost: 0.0001 }],
  ])('usage that cannot be trusted (%s) settles the reservation', async (_name, bad) => {
    const { result } = await runTurn(provider(() => sse(frames(chunk({ content: 'Alex.' }, 'stop', { usage: bad })))).adapter, input('openrouter'));
    expect(result.usageFinal).toBe(false);
  });

  it('an error inside the stream leaves the answer incomplete and the cost unknown', async () => {
    const stream = frames(chunk({ content: 'Alex.' }), { ...chunk({ content: '' }, 'error', { usage: finalUsage }), error: { code: 502, message: 'Provider disconnected unexpectedly' } });
    const { events, result } = await runTurn(provider(() => sse(stream)).adapter, input('openrouter'));
    expect(result).toMatchObject({ complete: false, usageFinal: false, rejectedBeforeStream: false });
    expect(events.map((e) => e.type)).not.toContain('handoff');
    // the client's chunk schema drops `error` beside `choices`: the adapter must see it on the wire itself
    expect(await partsOf(provider(() => sse(stream)).adapter, input('openrouter'))).toContainEqual({ type: 'error' });
  });

  it('a close without finish_reason is not a finished answer, even after a tool call', async () => {
    const stream = frames(chunk({ content: 'Alex.' }), chunk({ tool_calls: [{ index: 0, id: 'c', type: 'function', function: { name: 'offer_handoff', arguments: '{"reason":' } }] }));
    const { result } = await runTurn(provider(() => sse(stream)).adapter, input('openrouter'));
    expect(result).toMatchObject({ complete: false, usageFinal: false, handoff: null });
  });

  it('a length cut is not a finished answer, but its usage is billed and final', async () => {
    const { result } = await runTurn(provider(() => sse(frames(chunk({ content: 'Alex.' }, 'length', { usage: finalUsage })))).adapter, input('openrouter'));
    expect(result).toMatchObject({ complete: false, usageFinal: true });
  });

  it('a keep-alive comment alone yields nothing', async () => {
    expect(await partsOf(provider(() => sse(': OPENROUTER PROCESSING\n\n')).adapter, input('openrouter'))).toEqual([]);
  });
});
