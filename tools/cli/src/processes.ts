// What a preview needs from this machine: processes that run until stopped, a look at a port, and the stop signals.
import { spawn } from 'node:child_process';
import { connect } from 'node:net';

/** A process that shows its output in this terminal and runs until it ends or is stopped. */
export type ProcessSpec = { label: string; command: string; args: string[]; cwd: string; env: Record<string, string | undefined> };
export type Running = { label: string; done: Promise<number>; stop(signal: NodeJS.Signals): void; kill(): void };

export function startProcess({ label, command, args, cwd, env }: ProcessSpec): Running {
  // a group of its own, so a stop reaches what a launcher started; Windows has none, and detached would open a window
  const ownGroup = process.platform !== 'win32';
  // no stdin: a process outside the terminal's group is stopped by the system when it reads from it
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'inherit', 'inherit'], detached: ownGroup, windowsHide: true });
  const send = (signal: NodeJS.Signals) => {
    if (!ownGroup || child.pid === undefined) return void child.kill(signal);
    try {
      process.kill(-child.pid, signal);
    } catch {
      // nothing of the group is left
    }
  };
  const groupLeft = () => {
    if (!ownGroup || child.pid === undefined) return false;
    try {
      process.kill(-child.pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  // a CLI that crashed must not leave a server running
  const onExit = () => send('SIGKILL');
  process.once('exit', onExit);
  const done = new Promise<number>((resolve) => {
    const finish = (code: number) => {
      if (!groupLeft()) process.off('exit', onExit);
      resolve(code);
    };
    child.on('error', (error) => {
      console.error(`could not run ${label}: ${error.message}`);
      finish(1);
    });
    child.on('exit', (code) => finish(code ?? 1));
  });
  return { label, done, stop: send, kill: () => send('SIGKILL') };
}

/** The part of a socket a probe uses. */
type Attempt = {
  setTimeout(ms: number, onTimeout: () => void): unknown;
  once(event: 'connect' | 'error', handler: (error?: NodeJS.ErrnoException) => void): unknown;
  destroy(): unknown;
};
export type Connector = (to: { host: string; port: number }) => Attempt;

// a refusal on loopback takes about two seconds on Windows
const PROBE_TIMEOUT_MS = 5000;
// what a machine without IPv6 answers for ::1
const NO_IPV6 = ['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENETUNREACH'];

/** Only a refusal says that nothing listens: a connect, a timeout and any other error all count as in use. */
const answers = (host: string, port: number, connector: Connector) =>
  new Promise<boolean>((resolve) => {
    let socket: Attempt;
    try {
      socket = connector({ host, port });
    } catch {
      return resolve(true);
    }
    const finish = (value: boolean) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => finish(true));
    socket.once('connect', () => finish(true));
    socket.once('error', (error) => finish(!(error?.code === 'ECONNREFUSED' || (host === '::1' && NO_IPV6.includes(error?.code ?? '')))));
  });

/** True unless both loopback addresses show that nothing listens on the port. */
export const portInUse = async (port: number, connector: Connector = connect): Promise<boolean> =>
  (await Promise.all(['127.0.0.1', '::1'].map((host) => answers(host, port, connector)))).includes(true);

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;

/** Until released, a stop signal goes to `handler` and no longer ends this process. */
export function catchSignals(handler: (signal: NodeJS.Signals) => void): () => void {
  STOP_SIGNALS.forEach((signal) => process.on(signal, handler));
  return () => STOP_SIGNALS.forEach((signal) => process.off(signal, handler));
}
