// Test-only: the real AI SDK provider models over a fake `fetch`. Nothing here can reach the network.
import { createOpenAI } from '@ai-sdk/openai';
import { readFileSync } from 'node:fs';
import type { CorpusDoc } from '../../corpus/schema';
import { CHAT_CONFIG } from '../config';
import type { ChatConfig } from '../config';
import { runChatTurn } from '../run';
import type { TurnResult } from '../run';
import type { ChatEvent } from '../types';
import { openaiProvider } from './openai';
import { openrouterProvider } from './openrouter';
import type { ChatProvider, ProviderPart, TurnInput } from './types';

export const DOCS: CorpusDoc[] = [
  {
    slug: 'profile',
    type: 'profile',
    title: 'Profile',
    url: null,
    frontmatter: { type: 'profile', title: 'Profile', name: 'Alex', tagline: 't', email: 'alex@example.com', links: { github: 'https://github.com/a', linkedin: 'https://linkedin.com/in/a' }, example_questions: ['q'] },
    body: 'Corpus body about Alex.',
  },
  {
    slug: 'experience-acme',
    type: 'experience',
    title: 'Senior Software Engineer, Acme',
    url: null,
    frontmatter: { type: 'experience', title: 'Senior Software Engineer, Acme', company: 'Acme', role: 'Senior Software Engineer', start: '2023-01', end: null, summary: 'Led the Wishlists migration', anchor: 'experience-acme' },
    body: 'Alex joined Acme in January 2023.',
  },
];

export const config = (provider: 'openai' | 'openrouter'): ChatConfig => ({ ...CHAT_CONFIG, provider, model: provider === 'openai' ? 'gpt-test' : 'openai/gpt-test', prices: { input: 2, output: 10, cacheRead: 0.5, cacheWrite: 4 } });

export const QUESTION = 'visitor question marker-7731';
export const input = (provider: 'openai' | 'openrouter', over: Partial<TurnInput> = {}): TurnInput => ({ docs: DOCS, history: [], question: QUESTION, today: '2026-11-17', config: config(provider), ...over });

export const fixture = (name: string): string => readFileSync(new URL(`../__fixtures__/${name}`, import.meta.url), 'utf8');

export type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
export type Fake = { fetch: typeof fetch; sent: Sent[] };

export function fakeFetch(respond: () => Response): Fake {
  const sent: Sent[] = [];
  return {
    sent,
    fetch: async (url, init) => {
      sent.push({ url: String(url), headers: Object.fromEntries(new Headers(init?.headers).entries()), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return respond();
    },
  };
}

/** A 200 event stream sent in `size`-byte pieces, which then closes, or fails when `cut`. */
export function sse(text: string, options: { cut?: boolean; size?: number; hang?: boolean; onCancel?: () => void } = {}): Response {
  const bytes = new TextEncoder().encode(text);
  const size = options.size ?? bytes.length;
  let at = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at < bytes.length) {
        controller.enqueue(bytes.slice(at, at + size));
        at += size;
      } else if (options.cut) controller.error(new TypeError('terminated'));
      else if (!options.hang) controller.close();
      else return new Promise<void>(() => {});
      return undefined;
    },
    cancel() {
      options.onCancel?.();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

export const frames = (...data: unknown[]): string => data.map((d) => `data: ${JSON.stringify(d)}\n\n`).join('');

export const adapters: Record<'openai' | 'openrouter', (fetch: typeof globalThis.fetch) => ChatProvider> = {
  openai: (fetch) => openaiProvider((model, watched) => createOpenAI({ apiKey: 'test-key', baseURL: 'http://127.0.0.1:1/v1', fetch: watched }).responses(model), fetch),
  openrouter: (fetch) => openrouterProvider((model, watched) => createOpenAI({ apiKey: 'test-key', baseURL: 'http://127.0.0.1:1/api/v1', fetch: watched }).chat(model), fetch),
};

export async function partsOf(provider: ChatProvider, turn: TurnInput): Promise<ProviderPart[]> {
  const parts: ProviderPart[] = [];
  for await (const part of provider.stream(turn, new AbortController().signal)) parts.push(part);
  return parts;
}

export async function runTurn(provider: ChatProvider, turn: TurnInput): Promise<{ events: ChatEvent[]; result: TurnResult }> {
  const gen = runChatTurn({ provider, docs: turn.docs, history: turn.history, question: turn.question, cfg: turn.config, today: turn.today });
  const events: ChatEvent[] = [];
  let step = await gen.next();
  while (!step.done) {
    events.push(step.value);
    step = await gen.next();
  }
  return { events, result: step.value };
}

export const textOf = (items: readonly { type: string; text?: string }[]): string => items.map((i) => (i.type === 'text' ? i.text : '')).join('');
