import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateVersion } from './activate';
import { DeployHookError, triggerDeployHook } from './deployHook';
import { FakeCorpusDb } from './fake-db';

let db: FakeCorpusDb;
let log: ReturnType<typeof vi.fn<(message: string) => void>>;

async function readyVersion(): Promise<string> {
  const id = await db.createDraft('test');
  await db.insertDocs(id, [{ slug: 'profile', type: 'profile', title: 'P', url: null, frontmatter: {}, body: 'b' } as never]);
  const { content_hash } = await db.getVersion(id);
  await db.recordEvalPass(id, content_hash as string, {}, 'a'.repeat(64), 'full', ['a']);
  return id;
}

beforeEach(() => {
  db = new FakeCorpusDb();
  log = vi.fn();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('activateVersion', () => {
  it('activates, then calls the hook exactly once', async () => {
    const id = await readyVersion();
    const hook = vi.fn(async () => {
      // the page rebuild must see the new active version
      expect(await db.activeVersionId()).toBe(id);
    });
    await activateVersion(id, db, hook, log);
    expect(hook).toHaveBeenCalledTimes(1);
    expect((await db.getVersion(id)).status).toBe('active');
  });

  it('does not call the hook when db.activate throws, and rethrows the database error', async () => {
    const id = await readyVersion();
    db.failActivate = new Error('activate version: no passing eval');
    const hook = vi.fn(async () => {});
    await expect(activateVersion(id, db, hook, log)).rejects.toThrow('no passing eval');
    expect(hook).not.toHaveBeenCalled();
  });

  it('adds no bypass: a version without a passing eval is refused by the database and no hook runs', async () => {
    const draft = await db.createDraft('x');
    const hook = vi.fn(async () => {});
    await expect(activateVersion(draft, db, hook, log)).rejects.toThrow(/no passing eval/);
    expect(hook).not.toHaveBeenCalled();
    expect((await db.getVersion(draft)).status).toBe('draft');
  });

  it('rolls back: re-activating an archived version archives the current one and fires the hook', async () => {
    const first = await readyVersion();
    const second = await readyVersion();
    await activateVersion(first, db, async () => {}, log);
    await activateVersion(second, db, async () => {}, log);
    expect((await db.getVersion(first)).status).toBe('archived');
    const hook = vi.fn(async () => {});
    await activateVersion(first, db, hook, log);
    expect((await db.getVersion(first)).status).toBe('active');
    expect((await db.getVersion(second)).status).toBe('archived');
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('with the hook URL unset: logs a warning, still activates', async () => {
    vi.stubEnv('VERCEL_DEPLOY_HOOK_URL', '');
    const id = await readyVersion();
    const warn = vi.fn();
    const fetchFn = vi.fn();
    await activateVersion(id, db, () => triggerDeployHook(undefined, { fetch: fetchFn, warn }), log);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(fetchFn).not.toHaveBeenCalled();
    expect((await db.getVersion(id)).status).toBe('active');
  });

  it('an unknown version fails before the hook', async () => {
    const hook = vi.fn(async () => {});
    await expect(activateVersion('nope', db, hook, log)).rejects.toThrow(/not found/);
    expect(hook).not.toHaveBeenCalled();
  });

  describe('hook failure after a successful activation', () => {
    it('keeps the version active and throws a DeployHookError telling the owner to re-run', async () => {
      const id = await readyVersion();
      const hook = vi.fn(async () => {
        throw new DeployHookError('deploy hook responded 500 Internal Server Error');
      });
      const error = await activateVersion(id, db, hook, log).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DeployHookError);
      const message = (error as Error).message;
      expect(message).toContain(`corpus version ${id} is active`);
      expect(message).toContain('500 Internal Server Error');
      expect(message).toContain(`pnpm corpus activate ${id}`);
      expect(message).toMatch(/safe to re-run/);
      expect((error as Error).cause).toBeUndefined(); // the raw error never rides along (a logger could print it)
      expect((await db.getVersion(id)).status).toBe('active');
    });

    it('does not echo the message of an unexpected (non-DeployHookError) hook failure', async () => {
      const id = await readyVersion();
      const error = await activateVersion(id, db, async () => {
        throw new Error('leaks https://hooks.example/SECRET');
      }, log).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DeployHookError);
      expect((error as Error).message).not.toContain('SECRET');
      expect((error as Error).message).toContain(`pnpm corpus activate ${id}`);
    });

    it('a re-run on the already-active version skips the RPC, logs it, and re-fires the hook', async () => {
      const id = await readyVersion();
      await activateVersion(id, db, async () => {
        throw new DeployHookError('deploy hook responded 502 Bad Gateway');
      }, log).catch(() => {});
      const activateSpy = vi.spyOn(db, 'activate');
      const hook = vi.fn(async () => {});
      await activateVersion(id, db, hook, log);
      expect(activateSpy).not.toHaveBeenCalled();
      expect(hook).toHaveBeenCalledTimes(1);
      expect(log.mock.calls.map((c) => c[0]).join('\n')).toMatch(/already active/);
    });
  });
});
