// Unit tests for the harness's teardown and signal cleanup, with fakes (no Supabase needed).
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { createTeardown, installSignalCleanup } from './teardown.ts';
import type { Rig, TeardownOps } from './teardown.ts';

function fakes(rig: Partial<Rig> = {}, failing: string[] = []) {
  const calls: string[] = [];
  const step = (name: string) => {
    calls.push(name);
    if (failing.includes(name)) throw new Error(`${name} failed`);
  };
  const full: Rig = { startedStack: false, cancelled: false, serve: { pid: 1 }, fake: { close: async () => step('fake.close') }, envDir: '/tmp/chat-it-x', ...rig };
  const ops: TeardownOps = {
    killInFlight: () => step('killInFlight'),
    killServe: async () => step('killServe'),
    removeDir: () => step('removeDir'),
    removeContainers: async (names) => step(`removeContainers ${names.join(',')}`),
    stopStack: async () => step('stopStack'),
  };
  return { calls, rig: full, ops };
}

describe('createTeardown', () => {
  it('stops whatever exists, in order, and only stops the stack when this run started it', async () => {
    const own = fakes({ startedStack: true });
    await createTeardown(own.rig, own.ops)();
    expect(own.calls).toEqual(['killInFlight', 'killServe', 'fake.close', 'removeDir', 'stopStack']);
    expect(own.rig.cancelled).toBe(true);

    const borrowed = fakes({ startedStack: false });
    await createTeardown(borrowed.rig, borrowed.ops)();
    expect(borrowed.calls).not.toContain('stopStack');
  });

  it('cleans up a partial rig (nothing but a stack that was started)', async () => {
    const partial = fakes({ startedStack: true });
    delete partial.rig.serve;
    delete partial.rig.fake;
    delete partial.rig.envDir;
    await createTeardown(partial.rig, partial.ops)();
    expect(partial.calls).toEqual(['killInFlight', 'stopStack']);
  });

  it('is idempotent: a second call (and a concurrent one) does nothing more', async () => {
    const { calls, rig, ops } = fakes({ startedStack: true });
    const teardown = createTeardown(rig, ops);
    await Promise.all([teardown(), teardown()]);
    await teardown();
    expect(calls).toHaveLength(5);
  });

  it('a failing step does not skip the others', async () => {
    const { calls, rig, ops } = fakes({ startedStack: true }, ['killServe', 'removeDir']);
    await expect(createTeardown(rig, ops)()).resolves.toBeUndefined();
    expect(calls).toEqual(['killInFlight', 'killServe', 'fake.close', 'removeDir', 'stopStack']);
  });

  it('removes the bridge containers first (one shares the function\'s network), also when only their names exist', async () => {
    const own = fakes({ startedStack: true, bridges: ['a', 'b'] });
    await createTeardown(own.rig, own.ops)();
    expect(own.calls).toEqual(['killInFlight', 'removeContainers a,b', 'killServe', 'fake.close', 'removeDir', 'stopStack']);
  });

  it("puts the generated model config back after the function is stopped, also when stopping it fails", async () => {
    for (const failing of [[], ['killServe']]) {
      const own = fakes({}, failing);
      own.rig.restoreModel = () => void own.calls.push('restoreModel');
      await createTeardown(own.rig, own.ops)();
      expect(own.calls.indexOf('restoreModel')).toBeGreaterThan(own.calls.indexOf('killServe'));
    }
  });

  it('sees resources that are added to the rig after it was created', async () => {
    const { calls, rig, ops } = fakes();
    delete rig.envDir;
    const teardown = createTeardown(rig, ops);
    rig.envDir = '/tmp/chat-it-late';
    await teardown();
    expect(calls).toContain('removeDir');
  });
});

describe('installSignalCleanup', () => {
  function host() {
    const emitter = new EventEmitter();
    const killed: Array<[number, string]> = [];
    return { emitter, killed, proc: Object.assign(emitter, { pid: 4242, kill: (pid: number, signal: string) => void killed.push([pid, signal]) }) };
  }

  it('runs the teardown on SIGINT and SIGTERM, then re-raises the signal', async () => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      const { proc, killed, emitter } = host();
      const order: string[] = [];
      installSignalCleanup(
        async () => {
          order.push('teardown');
          await new Promise((resolve) => setTimeout(resolve, 10));
          order.push('teardown done');
        },
        proc,
      );
      emitter.emit(signal);
      emitter.emit(signal); // a second signal while cleaning up does nothing
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(order).toEqual(['teardown', 'teardown done']);
      expect(killed).toEqual([[4242, signal]]);
      expect(emitter.listenerCount('SIGINT') + emitter.listenerCount('SIGTERM')).toBe(0);
    }
  });

  it('the returned function removes the handlers', () => {
    const { proc, emitter } = host();
    const uninstall = installSignalCleanup(async () => undefined, proc);
    expect(emitter.listenerCount('SIGINT')).toBe(1);
    uninstall();
    expect(emitter.listenerCount('SIGINT') + emitter.listenerCount('SIGTERM')).toBe(0);
  });
});
