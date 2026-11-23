// Spec 7.7 and 13: chat and judge run on any provider, each with its own key. No real call: the fetch is injected.
import { PROVIDERS } from '@portfolio/shared/chat';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { evalClients } from './clients';
import { resolveEvalKeys } from './cli';
import { runEvals } from './runner';
import { HOSTS, PRICES, configOf, exampleDocs, fakeProviders } from './testkit';

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('fetch', () => {
    throw new Error('a real network call');
  });
  // nothing in the environment may redirect a key or replace it
  for (const name of ['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL']) vi.stubEnv(name, 'http://evil.example');
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY']) vi.stubEnv(name, 'key-from-the-environment');
  // the Anthropic SDK reads this whatever it is given, and lets it replace the auth header
  vi.stubEnv('ANTHROPIC_CUSTOM_HEADERS', 'Authorization: Bearer key-from-the-environment\nx-extra-header: from-the-environment');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** The keys in a request's auth headers (the Anthropic SDK chooses between the two headers). */
const authKeys = (headers: Record<string, string>): string[] =>
  [headers['authorization']?.replace(/^Bearer /, ''), headers['x-api-key']].filter((key) => key !== undefined);

const pairs = PROVIDERS.flatMap((chat) => PROVIDERS.map((judge) => [chat, judge] as const));

describe('a key is only ever sent to its own provider', () => {
  it.each(pairs)('chat on %s, judge on %s', async (chat, judge) => {
    const config = configOf(chat, judge);
    const env = {
      [`${chat.toUpperCase()}_EVAL_API_KEY`]: `eval-key-of-${chat}`,
      [`${judge.toUpperCase()}_EVAL_API_KEY`]: `eval-key-of-${judge}`,
    };
    const fake = fakeProviders();
    const report = await runEvals({
      clients: evalClients(resolveEvalKeys(env, config, () => {}), config, fake.fetch),
      docs: exampleDocs,
      cases: [{ id: 'a', category: 'fact', question: 'q', mustCite: true }],
      model: config.chat.model,
      prices: PRICES,
      judge: config.judge,
      repeats: 1,
      contentHashOrFixture: 'example:abc',
      today: '2026-11-27',
      retryDelayMs: 0,
    });
    expect(report.results[0]!.failures).toEqual([]);
    expect(report).toMatchObject({ pass: true, provider: chat, model: `${chat}-chat-model`, judgeModel: `${judge}-judge-model`, citationRate: { cited: 1, expected: 1 } });
    expect(new Set(fake.seen.map((s) => s.kind))).toEqual(new Set(chat === 'anthropic' ? ['count', 'chat', 'judge'] : ['chat', 'judge']));
    for (const sent of fake.seen) {
      const provider = sent.kind === 'judge' ? judge : chat;
      expect(sent.url.protocol).toBe('https:');
      expect(sent.url.host).toBe(HOSTS[provider]);
      expect(authKeys(sent.headers)).toEqual([`eval-key-of-${provider}`]);
      expect(sent.headers['x-extra-header']).toBeUndefined();
      const everything = JSON.stringify([sent.headers, sent.body]);
      if (chat !== judge) expect(everything).not.toContain(`eval-key-of-${provider === chat ? judge : chat}`);
      expect(everything).not.toContain('key-from-the-environment');
    }
  });

  it("with chat and judge on different providers, the judge sends only its own key, to its own provider", async () => {
    const fake = fakeProviders();
    const clients = evalClients({ chat: 'chat-only', judge: 'judge-only' }, configOf('openai', 'openrouter'), fake.fetch);
    await clients.judge.ask({ model: 'm', system: 's', prompt: 'p', schema: { type: 'object' }, maxTokens: 10, timeoutMs: 1000 });
    expect(fake.seen.map((s) => [s.url.host, s.headers['authorization']])).toEqual([['openrouter.ai', 'Bearer judge-only']]);
  });
});
