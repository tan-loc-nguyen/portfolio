// The same controller against Node's real fetch (undici) and a real local HTTP server streaming in small, delayed
// chunks: checks what the fake-fetch tests assume (abort tears the connection down, a dropped connection surfaces as an
// error, a multi-byte character split across TCP writes survives). No fake timers here.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatEvent } from '@portfolio/shared';
import { enc, frame } from '../../test-support/chat-kit';
import { ChatController } from './ChatController';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const done: ChatEvent = { type: 'done', complete: true, retryable: false, visitorMessages: 1 };

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? (server.closeAllConnections(), server.close(() => r())) : r())));

async function start(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void | Promise<void>) {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => void handler(req, res, body));
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/chat?forceFunctionRegion=eu-west-1`;
}

const waitFor = async (cond: () => boolean, ms = 2000) => {
  for (const start = Date.now(); !cond(); ) {
    if (Date.now() - start > ms) throw new Error('timed out waiting');
    await sleep(5);
  }
};

describe('ChatController over real fetch', () => {
  it('streams an answer written in tiny delayed pieces, split inside a multi-byte character', async () => {
    let received: unknown;
    const endpoint = await start(async (req, res, body) => {
      received = { method: req.method, contentType: req.headers['content-type'], body: JSON.parse(body) };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const bytes = enc.encode(`: ping\n\n${frame({ type: 'text', text: 'Tiếng Việt 🙂 ế' })}${frame(done)}`);
      for (let i = 0; i < bytes.length; i += 3) {
        res.write(bytes.subarray(i, i + 3));
        await sleep(1);
      }
      res.end();
    });
    const chat = new ChatController({ endpoint, storage: null });
    chat.send(' hello ');
    await waitFor(() => chat.getSnapshot().status === 'idle');
    expect(chat.getSnapshot().messages.at(-1)).toMatchObject({ text: 'Tiếng Việt 🙂 ế', complete: true });
    expect(received).toMatchObject({ method: 'POST', contentType: 'application/json', body: { message: 'hello', sessionId: chat.getSnapshot().sessionId } });
  });

  it('cancel() aborts the real request: the server sees the connection close and the chat is idle', async () => {
    let closed = false;
    const endpoint = await start((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(frame({ type: 'text', text: 'start' }));
      res.on('close', () => (closed = true));
    });
    const chat = new ChatController({ endpoint, storage: null });
    chat.send('q');
    await waitFor(() => chat.getSnapshot().messages.at(-1)?.text === 'start');
    chat.cancel();
    expect(chat.getSnapshot().status).toBe('idle');
    await waitFor(() => closed);
    expect(chat.getSnapshot().messages.at(-1)).toMatchObject({ text: 'start', complete: false });
  });

  it('a connection dropped mid-answer is unavailable (retryable) with the partial text kept', async () => {
    const endpoint = await start(async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(frame({ type: 'text', text: 'partial' }));
      await sleep(20);
      res.destroy();
    });
    const chat = new ChatController({ endpoint, storage: null });
    chat.send('q');
    await waitFor(() => chat.getSnapshot().status === 'idle');
    expect(chat.getSnapshot()).toMatchObject({ lastNotice: 'unavailable', unavailableRetryable: true });
    expect(chat.getSnapshot().messages.at(-1)).toMatchObject({ text: 'partial', complete: false });
  });

  it('HTTP 403 is unavailable, not retryable, and its body never reaches the state', async () => {
    const endpoint = await start((_req, res) => {
      res.writeHead(403, { 'content-type': 'application/json' }).end('{"error":"forbidden","secret":"LEAK"}');
    });
    const chat = new ChatController({ endpoint, storage: null });
    chat.send('q');
    await waitFor(() => chat.getSnapshot().status === 'idle');
    expect(chat.getSnapshot()).toMatchObject({ lastNotice: 'unavailable', unavailableRetryable: false });
    expect(JSON.stringify(chat.getSnapshot())).not.toContain('LEAK');
  });

  it('connection refused is unavailable (retryable)', async () => {
    const endpoint = await start(() => {});
    await new Promise<void>((r) => server!.close(() => r()));
    const chat = new ChatController({ endpoint, storage: null });
    chat.send('q');
    await waitFor(() => chat.getSnapshot().status === 'idle');
    expect(chat.getSnapshot()).toMatchObject({ lastNotice: 'unavailable', unavailableRetryable: true });
    server = undefined;
  });
});
