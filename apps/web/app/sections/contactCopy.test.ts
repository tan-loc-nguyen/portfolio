import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOLD_MS, createCopier, createReturner, parseFrameMs, statusText, writeToClipboard, type CopyStatus, type Phase } from './contactCopy';

const setup = (writeText: (t: string) => Promise<void>, clipboard = true) => {
  const seen: CopyStatus[] = [];
  const copier = createCopier({ text: 'alex@example.com', getClipboard: () => (clipboard ? { writeText } : undefined), onStatus: (s) => seen.push(s) });
  return { seen, copier };
};

describe('writeToClipboard', () => {
  it('calls writeText synchronously (inside the click), true on success', async () => {
    const writeText = vi.fn(async () => undefined);
    const done = writeToClipboard('a@b.c', { writeText });
    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledWith('a@b.c');
    expect(await done).toBe(true);
  });
  it('is false for a rejected write, a throwing write and a missing clipboard', async () => {
    expect(await writeToClipboard('x', { writeText: () => Promise.reject(new Error('denied')) })).toBe(false);
    expect(
      await writeToClipboard('x', {
        writeText: () => {
          throw new Error('sync');
        },
      }),
    ).toBe(false);
    expect(await writeToClipboard('x', undefined)).toBe(false);
  });
});

describe('createCopier', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('holds copied for 3.5 s', () => {
    expect(HOLD_MS).toBe(3500);
  });

  it('copies once, shows copied, settles to ready after the delay', async () => {
    const writeText = vi.fn(async () => undefined);
    const { seen, copier } = setup(writeText);
    await copier.copy();
    expect(writeText).toHaveBeenCalledExactlyOnceWith('alex@example.com');
    expect(seen).toEqual(['copied']);
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(seen).toEqual(['copied']);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(['copied', 'ready']);
  });

  it('copying again copies again and shows copied for the full delay again', async () => {
    const writeText = vi.fn(async () => undefined);
    const { seen, copier } = setup(writeText);
    await copier.copy();
    vi.advanceTimersByTime(HOLD_MS);
    await copier.copy();
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(seen).toEqual(['copied', 'ready', 'copied']);
    vi.advanceTimersByTime(HOLD_MS);
    expect(seen.at(-1)).toBe('ready');
  });

  it('a copy during the copied window restarts the window', async () => {
    const { seen, copier } = setup(async () => undefined);
    await copier.copy();
    vi.advanceTimersByTime(HOLD_MS - 100);
    await copier.copy();
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(seen).not.toContain('ready');
    vi.advanceTimersByTime(1);
    expect(seen.at(-1)).toBe('ready');
  });

  it('a rejecting clipboard is failed, never copied, and does not settle', async () => {
    const { seen, copier } = setup(() => Promise.reject(new Error('denied')));
    await copier.copy();
    vi.advanceTimersByTime(HOLD_MS * 3);
    expect(seen).toEqual(['failed']);
  });

  it('no clipboard (insecure context) is failed', async () => {
    const { seen, copier } = setup(async () => undefined, false);
    await copier.copy();
    expect(seen).toEqual(['failed']);
  });

  it('after dispose nothing more is reported', async () => {
    const { seen, copier } = setup(async () => undefined);
    await copier.copy();
    copier.dispose();
    vi.advanceTimersByTime(HOLD_MS * 2);
    await copier.copy();
    expect(seen).toEqual(['copied']);
  });
});

describe('overlapping work leaks no timers', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('two copy() calls in flight at once leave exactly ONE hold timer, and dispose clears it', async () => {
    const resolvers: (() => void)[] = [];
    const writeText = () => new Promise<void>((resolve) => resolvers.push(resolve));
    const seen: CopyStatus[] = [];
    const copier = createCopier({ text: 'a@b.c', getClipboard: () => ({ writeText }), onStatus: (s) => seen.push(s) });
    const first = copier.copy();
    const second = copier.copy();
    resolvers.forEach((r) => r());
    await Promise.all([first, second]);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(HOLD_MS);
    expect(seen.filter((s) => s === 'ready')).toHaveLength(1);

    const third = copier.copy();
    const fourth = copier.copy();
    resolvers.forEach((r) => r());
    await Promise.all([third, fourth]);
    copier.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('createReturner.start() twice runs ONE phase chain, and dispose leaves no timer', () => {
    const seen: Phase[] = [];
    const returner = createReturner({ addressLength: 16, labelLength: 10, frameMs: () => 40, onPhase: (p) => seen.push(p) });
    returner.start();
    returner.start();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(17 * 40 + 11 * 40);
    expect(seen.filter((p) => p === 'retyping')).toHaveLength(1);
    expect(seen.filter((p) => p === 'idle')).toHaveLength(1);
    returner.start();
    returner.start();
    returner.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('parseFrameMs (the --frame token)', () => {
  it('reads ms and s values, and is 0 for anything else', () => {
    expect(parseFrameMs('40ms')).toBe(40);
    expect(parseFrameMs(' 0ms ')).toBe(0);
    expect(parseFrameMs('0.04s')).toBe(40);
    expect(parseFrameMs('')).toBe(0);
    expect(parseFrameMs('nope')).toBe(0);
  });
});

describe('createReturner (the stepped return to "Say hello?")', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const setup = (frame = 40) => {
    const seen: Phase[] = [];
    const returner = createReturner({ addressLength: 16, labelLength: 10, frameMs: () => frame, onPhase: (p) => seen.push(p) });
    return { seen, returner };
  };

  it('deletes the address one frame per character, then types the label back, then is idle', () => {
    const { seen, returner } = setup();
    returner.start();
    expect(seen).toEqual(['deleting']);
    vi.advanceTimersByTime(17 * 40 - 1);
    expect(seen).toEqual(['deleting']);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(['deleting', 'retyping']);
    vi.advanceTimersByTime(11 * 40);
    expect(seen).toEqual(['deleting', 'retyping', 'idle']);
  });

  it('with a 0 ms frame (reduced motion) every phase still arrives, without waiting', () => {
    const { seen, returner } = setup(0);
    returner.start();
    vi.runAllTimers();
    expect(seen).toEqual(['deleting', 'retyping', 'idle']);
  });

  it('dispose stops the remaining phases', () => {
    const { seen, returner } = setup();
    returner.start();
    returner.dispose();
    vi.advanceTimersByTime(5000);
    expect(seen).toEqual(['deleting']);
  });
});

describe('statusText (the live region)', () => {
  it('says the copied text, the failure text, or nothing', () => {
    expect(statusText('copied', 'Copied.', 'Failed.')).toBe('Copied.');
    expect(statusText('failed', 'Copied.', 'Failed.')).toBe('Failed.');
    expect(statusText('ready', 'Copied.', 'Failed.')).toBe('');
  });
});
