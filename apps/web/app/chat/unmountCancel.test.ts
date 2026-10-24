import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCancelOnUnmount } from './unmountCancel';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('createCancelOnUnmount (the ONE place that makes useChat StrictMode-safe)', () => {
  it('a real unmount cancels, on the next macrotask', () => {
    const cancel = vi.fn();
    const t = createCancelOnUnmount(cancel);
    const cleanup = t.mount();
    cleanup();
    expect(cancel).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('StrictMode: mount, cleanup, mount again in the same tick does NOT cancel', () => {
    const cancel = vi.fn();
    const t = createCancelOnUnmount(cancel);
    const cleanup1 = t.mount();
    cleanup1();
    t.mount();
    vi.runAllTimers();
    expect(cancel).not.toHaveBeenCalled();
  });

  it('after the re-mount, the real unmount still cancels', () => {
    const cancel = vi.fn();
    const t = createCancelOnUnmount(cancel);
    t.mount()();
    const cleanup2 = t.mount();
    cleanup2();
    vi.runAllTimers();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
