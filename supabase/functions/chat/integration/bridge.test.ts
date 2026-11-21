// Unit tests for the two TCP forwards the suite needs on the Docker CLI (no Docker needed).
import { spawn, spawnSync } from 'node:child_process';
import { createConnection, createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { FORWARD, dockerNames, functionBridgeArgs, hostRoute, modelBridgeArgs, publishedUrl } from './bridge.ts';

const names = dockerNames('portfolio');

describe('bridge', () => {
  it('names the CLI containers and network after the project id of config.toml', () => {
    expect(dockerNames('mine')).toEqual({
      edge: 'supabase_edge_runtime_mine',
      gateway: 'supabase_kong_mine',
      network: 'supabase_network_mine',
      modelBridge: 'chat-it-model-mine',
      functionBridge: 'chat-it-function-mine',
    });
  });

  it('the model bridge listens on the function container\'s own loopback only, so env.ts keeps accepting loopback alone', () => {
    const args = modelBridgeArgs(names, { image: 'kong:x', port: 4100, host: 'host.docker.internal' });
    expect(args).toEqual([
      'run', '--detach', '--rm', '--no-healthcheck', '--name', 'chat-it-model-portfolio', '--network', 'container:supabase_edge_runtime_portfolio',
      '--entrypoint', 'perl', 'kong:x', '-e', FORWARD, '127.0.0.1', '4100', 'host.docker.internal', '4100',
    ]);
    expect(args).not.toContain('--publish');
  });

  it('the function bridge goes straight to the edge runtime and is published on a free loopback port', () => {
    expect(functionBridgeArgs(names, { image: 'kong:x' })).toEqual([
      'run', '--detach', '--rm', '--no-healthcheck', '--name', 'chat-it-function-portfolio', '--network', 'supabase_network_portfolio',
      '--publish', '127.0.0.1::9000', '--entrypoint', 'perl', 'kong:x', '-e', FORWARD, '0.0.0.0', '9000', 'supabase_edge_runtime_portfolio', '8081',
    ]);
  });

  it('reads the published port, and the URL has the path the gateway would have left', () => {
    expect(publishedUrl('127.0.0.1:61234\n')).toBe('http://127.0.0.1:61234/chat');
    expect(() => publishedUrl('0.0.0.0:61234\n')).toThrow(/loopback/);
    expect(() => publishedUrl('')).toThrow(/loopback/);
  });

  it('reaches the host by name on Docker Desktop, and by the network gateway on Linux, binding the fake no wider', () => {
    expect(hostRoute('darwin', '172.18.0.1\n')).toEqual({ bind: '127.0.0.1', target: 'host.docker.internal' });
    expect(hostRoute('linux', '172.18.0.1\n')).toEqual({ bind: '172.18.0.1', target: '172.18.0.1' });
    expect(() => hostRoute('linux', '\n')).toThrow(/gateway/);
  });
});

// The suite checks that a cut stream and a visitor's hang-up arrive, so a close on either side must reach the other.
const hasPerl = process.platform !== 'win32' && spawnSync('perl', ['-MIO::Socket::INET', '-MIO::Select', '-e', '1']).status === 0;

describe.skipIf(!hasPerl)('the forward script', () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => cleanup.splice(0).forEach((done) => done()));

  const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
  const freePort = async () => {
    const server = createServer();
    const port = await listen(server);
    await new Promise((resolve) => server.close(resolve));
    return port;
  };
  const closed = (socket: Socket) => new Promise<void>((resolve) => socket.once('close', () => resolve()));
  const text = (socket: Socket) => new Promise<string>((resolve) => socket.once('data', (d: Buffer) => resolve(d.toString())));
  const connect = async (port: number): Promise<Socket> => {
    for (let n = 0; ; n++) {
      const socket = createConnection(port, '127.0.0.1');
      try {
        await new Promise((resolve, reject) => socket.once('connect', resolve).once('error', reject));
        cleanup.push(() => socket.destroy());
        return socket;
      } catch (error) {
        if (n > 50) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  };

  /** The forward in front of a TCP server; returns both ends of one connection. */
  async function pair() {
    let accept: (socket: Socket) => void = () => undefined;
    const accepted = new Promise<Socket>((resolve) => (accept = resolve));
    const server = createServer((socket) => accept(socket));
    const target = await listen(server);
    const port = await freePort();
    const forward = spawn('perl', ['-e', FORWARD, '127.0.0.1', String(port), '127.0.0.1', String(target)], { stdio: 'ignore' });
    cleanup.push(() => (forward.kill('SIGKILL'), server.close()));
    const client = await connect(port);
    return { client, upstream: await accepted };
  }

  it('carries bytes both ways, including more than one buffer of them', async () => {
    const { client, upstream } = await pair();
    const got = text(upstream);
    client.write('ping');
    await expect(got).resolves.toBe('ping');
    let received = 0;
    const all = new Promise<void>((resolve) => client.on('data', (d: Buffer) => (received += d.length) >= 1_000_000 && resolve()));
    upstream.write('x'.repeat(1_000_000));
    await all;
    expect(received).toBe(1_000_000);
  });

  it.each(['client', 'upstream'] as const)('closes the other side when the %s closes', async (side) => {
    const ends = await pair();
    const other = ends[side === 'client' ? 'upstream' : 'client'];
    other.resume();
    const gone = closed(other);
    ends[side].destroy();
    await gone;
  });
});
