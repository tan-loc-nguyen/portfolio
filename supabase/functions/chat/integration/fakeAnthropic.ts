// TEST ONLY (Task 6.4): a tiny Anthropic Messages API stand-in for the integration suite. Node only (`node:http`).
// It must never enter the Edge function's import graph: nothing under supabase/functions/chat/ imports this folder, and
// `check:deno` / `functions deploy` follow imports from index.ts only (see ./README.md).
//
// It speaks the streaming wire format the SDK expects (`POST /v1/messages`, `event: <type>` + `data: <json>` frames) and
// replays the RECORDED streams of Task 4.2 (packages/shared/src/chat/__fixtures__) with the model name rewritten to the one
// the request asked for. Which stream answers a request is decided by a queue the test fills before the request
// (`script('cited')`): deterministic, and a request nobody scripted gets a 418 and is recorded as `unscripted`.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

export type ScenarioName =
  /** The recorded cited answer (cited-answer.json). */
  | 'cited'
  /** The recorded `offer_handoff(not_in_corpus)` stream (handoff.json). */
  | 'handoff'
  /** A finished text answer with no citation and no handoff: the server adds the `safety_net` card. */
  | 'text_only'
  /** Partial text, then the connection is destroyed. */
  | 'cut'
  /** HTTP 529 (overloaded) before any stream event: the request was provably not billed. */
  | 'overloaded'
  /** Nothing is sent until `release()`; then the recorded cited answer (the concurrency test). */
  | 'slow_start'
  /** message_start and a first text delta, then silence until the client closes the socket or `release()` (the abort test). */
  | 'stall_after_text';

export type RecordedRequest = {
  index: number;
  method: string;
  path: string;
  /** The raw request body, exactly as received. */
  body: string;
  /** The body parsed (null if it was not JSON). */
  json: Record<string, unknown> | null;
  /** The scenario that answered it; null when the queue was empty (a 418 was sent). */
  scenario: ScenarioName | null;
  unscripted: boolean;
  /** The caller closed the socket before the response was complete (and we had not ended it ourselves). */
  clientClosed: boolean;
};

export type FakeAnthropic = {
  /** `http://<host>:<port>`: the value for ANTHROPIC_BASE_URL. */
  baseUrl: string;
  /** Every request received since the last `reset()`, in arrival order. */
  readonly requests: readonly RecordedRequest[];
  /** Queues the scenario(s) for the next request(s), first in, first out. */
  script(...scenarios: ScenarioName[]): void;
  /** Lets every held scenario (`slow_start`, `stall_after_text`) continue. */
  release(): void;
  /** Forgets recorded requests and the queue, and releases anything held. */
  reset(): void;
  /** Resolves once at least `count` requests were received (polls; rejects after `timeoutMs`). */
  waitForRequests(count: number, timeoutMs?: number): Promise<void>;
  close(): Promise<void>;
};

type RawEvent = { type: string } & Record<string, unknown>;

const FIXTURE_DIR = fileURLToPath(new URL('../../../../packages/shared/src/chat/__fixtures__/', import.meta.url));
const loadFixture = (name: string): RawEvent[] => JSON.parse(readFileSync(`${FIXTURE_DIR}${name}.json`, 'utf8')) as RawEvent[];

const CITED = loadFixture('cited-answer');
const HANDOFF = loadFixture('handoff');

const FRAME_GAP_MS = 2;
const HOLD_LIMIT_MS = 60_000;

const USAGE = { input_tokens: 47, cache_creation_input_tokens: 0, cache_read_input_tokens: 6072, output_tokens: 20 };

function textAnswer(model: string, chunks: string[], finish: boolean): RawEvent[] {
  const events: RawEvent[] = [
    {
      type: 'message_start',
      message: { model, type: 'message', role: 'assistant', content: [], stop_reason: null, stop_sequence: null, usage: { ...USAGE, output_tokens: 3 } },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ...chunks.map((text): RawEvent => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
  ];
  if (finish) {
    events.push(
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: USAGE },
      { type: 'message_stop' },
    );
  }
  return events;
}

/** A recorded stream with the model name of the request: the function's stream code watches for a model that differs. */
function withModel(events: RawEvent[], model: string): RawEvent[] {
  return events.map((event) => {
    if (event.type !== 'message_start') return event;
    const message = event.message as Record<string, unknown>;
    return { ...event, message: { ...message, model } };
  });
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function frame(event: RawEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * Starts the fake on `host` (default: loopback, which is also all the function accepts as ANTHROPIC_BASE_URL) and a free
 * port. For CI the host is a parameter: set INTEGRATION_FAKE_HOST (see ./README.md).
 */
export async function startFakeAnthropic(opts: { host?: string; port?: number } = {}): Promise<FakeAnthropic> {
  const host = opts.host ?? '127.0.0.1';
  const requests: RecordedRequest[] = [];
  const queue: ScenarioName[] = [];
  let held: Array<() => void> = [];
  const selfDestroyed = new WeakSet<ServerResponse>();

  const hold = (res: ServerResponse): Promise<void> =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, HOLD_LIMIT_MS);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      held.push(done);
      res.once('close', done);
    });

  async function respond(res: ServerResponse, scenario: ScenarioName, model: string): Promise<void> {
    if (scenario === 'overloaded') {
      res.writeHead(529, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }));
      return;
    }
    if (scenario === 'slow_start') await hold(res);
    if (res.destroyed) return;

    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const events =
      scenario === 'handoff'
        ? withModel(HANDOFF, model)
        : scenario === 'text_only'
          ? textAnswer(model, ['Alex enjoys ', 'long walks.'], true)
          : scenario === 'cut' || scenario === 'stall_after_text'
            ? textAnswer(model, scenario === 'cut' ? ['Alex worked ', 'at Acme as '] : ['Alex worked '], false)
            : withModel(CITED, model);

    for (const event of events) {
      if (res.destroyed) return;
      res.write(frame(event));
      await sleep(FRAME_GAP_MS);
    }
    if (scenario === 'cut') {
      // Let the partial text reach the client, then drop the connection without the terminating chunk.
      await sleep(25);
      res.destroy();
      return;
    }
    if (scenario === 'stall_after_text') {
      await hold(res);
      if (!res.destroyed) res.destroy();
      return;
    }
    res.end();
  }

  const server: Server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      let json: Record<string, unknown> | null = null;
      try {
        const parsed: unknown = JSON.parse(body);
        if (typeof parsed === 'object' && parsed !== null) json = parsed as Record<string, unknown>;
      } catch {
        json = null;
      }
      const path = (req.url ?? '').split('?')[0] ?? '';
      const record: RecordedRequest = {
        index: requests.length,
        method: req.method ?? '',
        path,
        body,
        json,
        scenario: null,
        unscripted: false,
        clientClosed: false,
      };
      requests.push(record);
      let ended = false;
      res.on('finish', () => {
        ended = true;
      });
      res.on('close', () => {
        if (!ended && !selfDestroyed.has(res)) record.clientClosed = true;
      });

      if (req.method !== 'POST' || path !== '/v1/messages') {
        record.unscripted = true;
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'unsupported by the fake' } }));
        return;
      }
      const scenario = queue.shift();
      if (scenario === undefined) {
        record.unscripted = true;
        res.writeHead(418, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'no scenario was scripted for this request' } }));
        return;
      }
      record.scenario = scenario;
      const model = typeof json?.['model'] === 'string' ? json['model'] : 'claude-sonnet-5-5';
      // `destroy()` calls we make ourselves (cut, stall release) must not read as a client hang-up.
      const originalDestroy = res.destroy.bind(res);
      res.destroy = ((error?: Error) => {
        selfDestroyed.add(res);
        return originalDestroy(error);
      }) as typeof res.destroy;
      await respond(res, scenario, model);
    })().catch(() => {
      if (!res.destroyed) res.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, host, resolve);
  });
  const { port } = server.address() as AddressInfo;

  const release = () => {
    const waiting = held;
    held = [];
    for (const done of waiting) done();
  };

  return {
    baseUrl: `http://${host}:${port}`,
    requests,
    script: (...scenarios) => {
      queue.push(...scenarios);
    },
    release,
    reset: () => {
      queue.length = 0;
      requests.length = 0;
      release();
    },
    async waitForRequests(count, timeoutMs = 15_000) {
      const deadline = Date.now() + timeoutMs;
      while (requests.length < count) {
        if (Date.now() > deadline) throw new Error(`fake Anthropic: expected ${count} request(s), saw ${requests.length}`);
        await sleep(20);
      }
    },
    close: () =>
      new Promise<void>((resolve) => {
        release();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
