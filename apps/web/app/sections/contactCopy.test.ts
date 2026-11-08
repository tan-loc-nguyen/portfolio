import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COPIED_MS, createCopier, statusText, writeToClipboard, type CopyStatus } from './contactCopy';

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

  it('copies once, shows copied, settles to ready after the delay', async () => {
    const writeText = vi.fn(async () => undefined);
    const { seen, copier } = setup(writeText);
    await copier.copy();
    expect(writeText).toHaveBeenCalledExactlyOnceWith('alex@example.com');
    expect(seen).toEqual(['copied']);
    vi.advanceTimersByTime(COPIED_MS - 1);
    expect(seen).toEqual(['copied']);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(['copied', 'ready']);
  });

  it('copying again copies again and shows copied for the full delay again', async () => {
    const writeText = vi.fn(async () => undefined);
    const { seen, copier } = setup(writeText);
    await copier.copy();
    vi.advanceTimersByTime(COPIED_MS);
    await copier.copy();
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(seen).toEqual(['copied', 'ready', 'copied']);
    vi.advanceTimersByTime(COPIED_MS);
    expect(seen.at(-1)).toBe('ready');
  });

  it('a copy during the copied window restarts the window', async () => {
    const { seen, copier } = setup(async () => undefined);
    await copier.copy();
    vi.advanceTimersByTime(COPIED_MS - 100);
    await copier.copy();
    vi.advanceTimersByTime(COPIED_MS - 1);
    expect(seen).not.toContain('ready');
    vi.advanceTimersByTime(1);
    expect(seen.at(-1)).toBe('ready');
  });

  it('a rejecting clipboard is failed, never copied, and does not settle', async () => {
    const { seen, copier } = setup(() => Promise.reject(new Error('denied')));
    await copier.copy();
    vi.advanceTimersByTime(COPIED_MS * 3);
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
    vi.advanceTimersByTime(COPIED_MS * 2);
    await copier.copy();
    expect(seen).toEqual(['copied']);
  });
});

describe('statusText (the live region)', () => {
  it('says the copied text, the failure text, or nothing', () => {
    expect(statusText('copied', 'Copied.', 'Failed.')).toBe('Copied.');
    expect(statusText('failed', 'Copied.', 'Failed.')).toBe('Failed.');
    expect(statusText('ready', 'Copied.', 'Failed.')).toBe('');
  });
});
