// The judge on OpenAI and OpenRouter, through the real AI SDK models over a fake fetch.
import { PROVIDERS } from '@portfolio/shared/chat';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { evalClients } from './clients';
import { JudgeError, judgeUncitedFacts } from './judge';
import { PRICES, configOf, fakeProviders, json, judgeReply } from './testkit';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('a real network call');
  });
});
afterEach(() => vi.unstubAllGlobals());

const JUDGE = { model: 'judge-model', prices: PRICES };
const SECRET = 'answer-quoting-the-corpus-5521';
const clientsFor = (provider: 'openai' | 'openrouter', fake: ReturnType<typeof fakeProviders>) => evalClients({ chat: 'k', judge: 'k' }, configOf(provider, provider), fake.fetch);
const ask = (provider: 'openai' | 'openrouter', fake: ReturnType<typeof fakeProviders>) => judgeUncitedFacts(clientsFor(provider, fake).judge, JUDGE, SECRET, { name: 'Alex' });
const CONFIG_COST = (1000 * 2 + 100 * 10) / 1_000_000;

describe.each(['openai', 'openrouter'] as const)('the judge on %s', (provider) => {
  it('asks for the JSON schema, once, and prices the usage', async () => {
    const fake = fakeProviders();
    const verdict = await ask(provider, fake);
    expect(verdict).toMatchObject({ uncitedFact: false, reason: 'all facts cited' });
    expect(verdict.costUsd).toBeCloseTo(CONFIG_COST, 10);
    expect(fake.seen).toHaveLength(1);
    const { url, body } = fake.seen[0]!;
    expect(url.pathname).toBe(provider === 'openai' ? '/v1/responses' : '/api/v1/chat/completions');
    const sent = JSON.stringify(body);
    expect(sent).toContain('json_schema');
    expect(sent).toContain('uncited_fact');
    expect(sent).toContain(SECRET);
    if (provider === 'openai') expect(body).toMatchObject({ model: 'judge-model', store: false, max_output_tokens: 2000 });
    else expect(body).toMatchObject({ model: 'judge-model', max_tokens: 2000 });
    expect(body['provider']).toEqual(provider === 'openai' ? undefined : { data_collection: 'deny', max_price: { prompt: '2', completion: '10' } });
  });

  it('a reply with no usage has an unknown cost (null), never zero', async () => {
    const noUsage = { ...judgeReply(provider), usage: undefined }; // JSON leaves it out
    const verdict = await ask(provider, fakeProviders({ judge: () => json(noUsage) }));
    expect(verdict.costUsd).toBeNull();
  });

  it('fails closed on a reply that is not the verdict, and still reports the cost', async () => {
    const error = await ask(provider, fakeProviders({ judge: () => json(judgeReply(provider, 'Sure, it is fine.')) })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JudgeError);
    expect((error as JudgeError).costUsd).toBeCloseTo(CONFIG_COST, 10);
  });

  it('a refused request keeps only the status: nothing of the request', async () => {
    const fake = fakeProviders({ judge: () => json({ error: { message: 'bad key', type: 'invalid_request_error' } }, 401) });
    const error = (await ask(provider, fake).catch((e: unknown) => e)) as JudgeError;
    expect(error.message).toContain('401');
    expect(error.cause).toMatchObject({ status: 401 });
    const { inspect } = await import('node:util');
    expect(inspect(error, { depth: 10 })).not.toContain(SECRET);
    expect(fake.seen).toHaveLength(1);
  });

  it('a failure inside a 200 reply carries no status, so it is never taken for a refusal', async () => {
    const error = (await ask(provider, fakeProviders({ judge: () => json({ error: { message: 'overloaded', code: 'x' }, output: [], choices: [] }) })).catch((e: unknown) => e)) as JudgeError;
    expect(error).toBeInstanceOf(JudgeError);
    expect((error.cause as { status?: unknown }).status).toBeUndefined();
  });
});

describe('the judge on OpenRouter: its price ceiling', () => {
  it('is the price this call is counted with, whatever model.yaml held when the client was built', async () => {
    const fake = fakeProviders();
    await judgeUncitedFacts(clientsFor('openrouter', fake).judge, { model: 'judge-model', prices: { input: 3, output: 7, cacheRead: 3, cacheWrite: 3 } }, SECRET, { name: 'Alex' });
    expect((fake.seen[0]!.body['provider'] as { max_price: unknown }).max_price).toEqual({ prompt: '3', completion: '7' });
  });

  it.each([503, 404])('a %i says that max_price may be why, and nothing of the request', async (status) => {
    const error = (await ask('openrouter', fakeProviders({ judge: () => json({ error: { message: 'x' } }, status) })).catch((e: unknown) => e)) as JudgeError;
    expect(error.message).toContain(`http ${status}`);
    expect(error.message).toContain('max_price');
    expect(error.message).not.toContain(SECRET);
  });

  it('is not named for another provider or another refusal', async () => {
    for (const [provider, status] of [['openai', 503], ['openrouter', 401]] as const) {
      const error = (await ask(provider, fakeProviders({ judge: () => json({ error: { message: 'x' } }, status) })).catch((e: unknown) => e)) as JudgeError;
      expect(error.message).not.toContain('max_price');
    }
  });
});

describe('the judge on OpenRouter: its own cost', () => {
  it('uses the reported cost when it is certain', async () => {
    const reply = judgeReply('openrouter') as { usage: Record<string, unknown> };
    reply.usage = { ...reply.usage, cost: 0.5, is_byok: false };
    expect((await ask('openrouter', fakeProviders({ judge: () => json(reply) }))).costUsd).toBe(0.5);
  });
});

it('the three providers are all covered by evalClients', () => {
  for (const provider of PROVIDERS) expect(evalClients({ chat: 'k', judge: 'k' }, configOf(provider, provider)).chat.name).toBe(provider);
});
