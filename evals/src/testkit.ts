// Test-only: one fake HTTP endpoint for all three providers. Nothing here can reach the network.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMarkdownDoc } from '@portfolio/shared';
import type { CorpusDoc, Prices } from '@portfolio/shared';
import type { ModelConfig, Provider } from '@portfolio/shared/chat';

const root = join(import.meta.dirname, '../..');
const fixtures = join(root, 'packages/shared/src/chat/__fixtures__');

export const exampleDocs: CorpusDoc[] = ['experience-acme', 'experience-globex', 'how-i-work', 'profile', 'project-wishlists', 'skills'].map((slug) =>
  parseMarkdownDoc(`${slug}.md`, readFileSync(join(root, 'data/example/corpus', `${slug}.md`), 'utf8')),
);

export const PRICES: Prices = { input: 2, output: 10, cacheRead: 0.5, cacheWrite: 4 };

export const configOf = (chat: Provider, judge: Provider): ModelConfig => ({
  chat: { provider: chat, model: `${chat}-chat-model`, prices: PRICES },
  judge: { provider: judge, model: `${judge}-judge-model`, prices: PRICES },
});

export const HOSTS: Record<Provider, string> = { anthropic: 'api.anthropic.com', openai: 'api.openai.com', openrouter: 'openrouter.ai' };

type Seen = { url: URL; headers: Record<string, string>; body: Record<string, unknown>; kind: 'chat' | 'judge' };

const anthropicStream = (): string =>
  (JSON.parse(readFileSync(join(fixtures, 'cited-answer.json'), 'utf8')) as Array<{ type: string }>).map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');

/** Each provider's cited answer. */
export const citedStream = (provider: Provider): string => (provider === 'anthropic' ? anthropicStream() : readFileSync(join(fixtures, `${provider}-cited.sse`), 'utf8'));

const VERDICT = JSON.stringify({ uncited_fact: false, reason: 'all facts cited' });

/** Each provider's non-streaming judge reply: 1000 tokens in, 100 out. */
export function judgeReply(provider: Provider, text: string = VERDICT): Record<string, unknown> {
  if (provider === 'anthropic') {
    return { id: 'msg_j', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 100 } };
  }
  if (provider === 'openai') {
    return {
      id: 'resp_j',
      created_at: 1,
      model: 'm',
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', id: 'msg_j', content: [{ type: 'output_text', text, annotations: [] }] }],
      usage: { input_tokens: 1000, output_tokens: 100 },
    };
  }
  return { id: 'gen-j', created: 1, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 100 } };
}

type FakeOptions = {
  chat?: (provider: Provider) => Response;
  judge?: (provider: Provider) => Response;
};

/** Claude events as they are produced, as a 200 event stream. */
export function claudeEventStream(events: Iterable<unknown> | AsyncIterable<unknown>): Response {
  const source = (async function* () {
    yield* events;
  })();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const step = await source.next();
      if (step.done === true) controller.close();
      else controller.enqueue(new TextEncoder().encode(`event: ${(step.value as { type: string }).type}\ndata: ${JSON.stringify(step.value)}\n\n`));
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

export const eventStream = (text: string): Response => new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
export const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function fakeProviders(options: FakeOptions = {}): { fetch: typeof globalThis.fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fake: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const provider = (Object.keys(HOSTS) as Provider[]).find((p) => HOSTS[p] === url.host);
    if (provider === undefined) throw new Error(`a request to an unknown host: ${url.host}`);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (!/\/(messages|responses|chat\/completions)$/.test(url.pathname)) throw new Error(`a request to an unknown path: ${url.pathname}`);
    const kind = body['stream'] === true ? 'chat' : 'judge';
    seen.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()), body, kind });
    if (kind === 'chat') return options.chat?.(provider) ?? eventStream(citedStream(provider));
    return options.judge?.(provider) ?? json(judgeReply(provider));
  };
  return { fetch: fake, seen };
}
