// The real process, port and signal helpers, run against this machine with throwaway Node children only.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { catchSignals, portInUse, startProcess, type Connector } from './processes';

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

const spec = (script: string, env: Record<string, string> = {}) => ({ label: 'child', command: process.execPath, args: ['-e', script], cwd: process.cwd(), env: { ...process.env, ...env } });
const pidFile = () => {
  dirs.push(mkdtempSync(join(tmpdir(), 'portfolio-pid-')));
  return join(dirs.at(-1)!, 'pid');
};
const writePid = (file: string, pid: string) => `require('fs').writeFileSync(${JSON.stringify(file)}, String(${pid}));`;
const pidFrom = (file: string) =>
  vi.waitFor(
    () => {
      const pid = Number(readFileSync(file, 'utf8'));
      expect(pid).toBeGreaterThan(0);
      return pid;
    },
    { timeout: 10_000, interval: 50 },
  );
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const gone = (pid: number) => vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 10_000, interval: 50 });

describe('startProcess', () => {
  it('resolves with the exit code, and the child gets the given environment', async () => {
    expect(await startProcess(spec('process.exit(process.env.SUPABASE_URL === "http://127.0.0.1:1" ? 3 : 4)', { SUPABASE_URL: 'http://127.0.0.1:1' })).done).toBe(3);
  });

  it('a program that cannot be started is an exit code, not a crash', async () => {
    expect(await startProcess({ ...spec(''), command: '/nonexistent/program' }).done).not.toBe(0);
  });

  // a launcher and the real server behind it: both have to end
  it.skipIf(process.platform === 'win32')('stop reaches the whole group', async () => {
    const [parent, child] = [pidFile(), pidFile()];
    const grandchild = `require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' })`;
    const running = startProcess(spec(`const c = ${grandchild}; ${writePid(child, 'c.pid')} ${writePid(parent, 'process.pid')} setTimeout(() => {}, 20000)`));
    const pids = [await pidFrom(parent), await pidFrom(child)];
    running.stop('SIGINT');
    await running.done;
    for (const pid of pids) await gone(pid);
  }, 30_000);

  it.skipIf(process.platform === 'win32')('kill ends a child that ignores the first signal', async () => {
    const file = pidFile();
    const running = startProcess(spec(`process.on('SIGINT', () => {}); ${writePid(file, 'process.pid')} setTimeout(() => {}, 20000)`));
    const pid = await pidFrom(file);
    running.stop('SIGINT');
    running.kill();
    expect(await running.done).not.toBe(0);
    await gone(pid);
  }, 30_000);

  it('leaves no listener behind once the child has ended', async () => {
    const before = process.listenerCount('exit');
    await startProcess(spec('0')).done;
    await vi.waitFor(() => expect(process.listenerCount('exit')).toBe(before));
  });
});

describe('portInUse', () => {
  const listen = (host: string) =>
    new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once('error', reject);
      server.listen(0, host, () => {
        servers.push(server);
        resolve((server.address() as { port: number }).port);
      });
    });

  it.each(['127.0.0.1', '::1'])('sees a server on %s, and that it is gone afterwards', async (host) => {
    const port = await listen(host);
    expect(await portInUse(port)).toBe(true);
    await new Promise((done) => servers.pop()!.close(done));
    expect(await portInUse(port)).toBe(false);
  });
});

describe('catchSignals', () => {
  const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;
  const counts = () => SIGNALS.map((signal) => process.listenerCount(signal));

  it('hands every stop signal to the handler, and takes its listeners away again', () => {
    const before = counts();
    const seen: string[] = [];
    const release = catchSignals((signal) => void seen.push(signal));
    expect(counts()).toEqual(before.map((n) => n + 1));
    // emitted, not sent: the test runner must not receive a real one
    for (const signal of SIGNALS) process.listeners(signal).at(-1)!(signal);
    expect(seen).toEqual([...SIGNALS]);
    release();
    expect(counts()).toEqual(before);
  });
});

// "free" lets a write go ahead, so only a refusal says it
describe('portInUse: what counts as free', () => {
  /** A connector whose attempts end as `outcome` says, per address. */
  function connector(outcome: (host: string) => string | 'connect' | 'timeout' | 'throws') {
    const timeouts: number[] = [];
    const hosts: string[] = [];
    let destroyed = 0;
    const connect: Connector = ({ host }) => {
      hosts.push(host);
      const result = outcome(host);
      if (result === 'throws') throw new Error('unusable');
      const handlers: Record<string, (error?: NodeJS.ErrnoException) => void> = {};
      queueMicrotask(() => {
        if (result === 'connect') handlers['connect']?.();
        else if (result === 'timeout') handlers['timeout']?.();
        else handlers['error']?.(Object.assign(new Error(result), { code: result }));
      });
      return {
        setTimeout: (ms, handler) => {
          timeouts.push(ms);
          handlers['timeout'] = handler;
        },
        once: (event, handler) => void (handlers[event] = handler),
        destroy: () => void destroyed++,
      };
    };
    return { connect, timeouts, hosts, destroyed: () => destroyed };
  }

  it('a refusal on both loopback addresses is free', async () => {
    const fake = connector(() => 'ECONNREFUSED');
    expect(await portInUse(55321, fake.connect)).toBe(false);
    expect(fake.hosts).toEqual(['127.0.0.1', '::1']);
    expect(fake.destroyed()).toBe(2);
  });

  it.each(['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENETUNREACH'])('a machine without IPv6 (%s on ::1) is still free', async (code) => {
    expect(await portInUse(55321, connector((host) => (host === '::1' ? code : 'ECONNREFUSED')).connect)).toBe(false);
  });

  it.each(['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENETUNREACH'])('the same error on 127.0.0.1 (%s) is not free', async (code) => {
    expect(await portInUse(55321, connector((host) => (host === '127.0.0.1' ? code : 'ECONNREFUSED')).connect)).toBe(true);
  });

  it.each(['EACCES', 'EPERM', 'ECONNRESET', 'ETIMEDOUT', 'EMFILE', 'EHOSTUNREACH'])('any other error (%s) counts as in use, on either address', async (code) => {
    for (const failing of ['127.0.0.1', '::1']) expect(await portInUse(55321, connector((host) => (host === failing ? code : 'ECONNREFUSED')).connect)).toBe(true);
  });

  it.each(['connect', 'timeout', 'throws'] as const)('%s counts as in use', async (outcome) => {
    expect(await portInUse(55321, connector((host) => (host === '127.0.0.1' ? outcome : 'ECONNREFUSED')).connect)).toBe(true);
  });

  // a refusal on loopback takes about two seconds on Windows
  it('waits five seconds before giving up', async () => {
    const fake = connector(() => 'ECONNREFUSED');
    await portInUse(55321, fake.connect);
    expect(fake.timeouts).toEqual([5000, 5000]);
  });
});
