// Test helpers shared by handler.test.ts (and the Task 6.2 tests). No vitest import, so it stays plain TypeScript.
import { ChatEventSchema } from '@portfolio/shared/chat';
import type { ChatEvent, CorpusDoc } from '@portfolio/shared/chat';
import type { BeginTurnResult, ChatDb, Deps } from './handler.ts';

export const ORIGIN = 'https://tan.dev';
export const PREVIEW = 'https://portfolio-git-feature-x-tan.vercel.app';
export const GATEWAY_IP = '203.0.113.7';
export const SESSION = '3f2b8c1e-5d4a-4b7e-9c0d-1a2b3c4d5e6f';
export const VERSION = '11111111-1111-4111-8111-111111111111';

export const TEST_ENV: Deps['env'] = {
  IP_HASH_SALT: 'test-salt',
  ALLOWED_ORIGINS: [ORIGIN, 'http://localhost:5173'],
  PREVIEW_ORIGIN_PATTERN: /^https:\/\/portfolio-[a-z0-9-]+-tan\.vercel\.app$/,
};

export type FakeDb = ChatDb & {
  calls: { method: string; args: unknown[] }[];
  count(method: string): number;
};

export const ADMITTED: BeginTurnResult = { allowed: true, visitorMessages: 1, nudge: false, versionId: VERSION, history: [] };

/** A recording ChatDb. Every method records its call; `overrides` replace behaviour. */
export function makeFakeDb(overrides: Partial<ChatDb> = {}, begin: BeginTurnResult | (() => BeginTurnResult) = ADMITTED): FakeDb {
  const calls: FakeDb['calls'] = [];
  const rec = <A extends unknown[], R>(method: string, fn: (...a: A) => R) => (...args: A): R => {
    calls.push({ method, args });
    return fn(...args);
  };
  const db: ChatDb = {
    beginTurn: rec('beginTurn', async () => (typeof begin === 'function' ? begin() : begin)),
    docs: rec('docs', async (versionId: string): Promise<CorpusDoc[]> => [{ slug: `doc-${versionId}` } as unknown as CorpusDoc]),
    saveTurn: rec('saveTurn', async () => {}),
    reserve: rec('reserve', async () => 'reservation-1'),
    settle: rec('settle', async () => {}),
    release: rec('release', async () => {}),
    logUnanswered: rec('logUnanswered', async () => true),
    finish: rec('finish', async () => {}),
    ...Object.fromEntries(Object.entries(overrides).map(([k, v]) => [k, rec(k, v as (...a: unknown[]) => unknown)])),
  };
  return Object.assign(db, { calls, count: (m: string) => calls.filter((c) => c.method === m).length });
}

export function chatRequest(
  body: unknown = { sessionId: SESSION, message: 'Hello' },
  opts: { origin?: string | null; ip?: string | null; method?: string; headers?: Record<string, string>; signal?: AbortSignal } = {},
): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...opts.headers };
  const origin = opts.origin === undefined ? ORIGIN : opts.origin;
  if (origin !== null) headers['origin'] = origin;
  const ip = opts.ip === undefined ? GATEWAY_IP : opts.ip;
  if (ip !== null) headers['cf-connecting-ip'] = ip;
  const method = opts.method ?? 'POST';
  const init: RequestInit = { method, headers };
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') init.body = typeof body === 'string' ? body : JSON.stringify(body);
  if (opts.signal) init.signal = opts.signal;
  return new Request('https://proj.supabase.co/functions/v1/chat', init);
}

/** Reads an SSE response to the end; every `data:` frame must be a valid ChatEvent (the shared schema). */
export async function readEvents(res: Response): Promise<{ events: ChatEvent[]; comments: string[]; raw: string }> {
  const raw = await res.text();
  const events: ChatEvent[] = [];
  const comments: string[] = [];
  for (const frame of raw.split('\n\n').filter(Boolean)) {
    if (frame.startsWith(':')) comments.push(frame);
    else if (frame.startsWith('data: ')) events.push(ChatEventSchema.parse(JSON.parse(frame.slice(6))));
    else throw new Error(`unexpected SSE frame: ${frame}`);
  }
  return { events, comments, raw };
}
