import { describe, expect, it, vi } from 'vitest';
import { createOpenStore } from './openStore';

describe('openStore (shared by the static ask button, the chips, the nav button and the lazy chat)', () => {
  it('starts closed, never opened, nothing pending', () => {
    const s = createOpenStore();
    expect(s.getSnapshot()).toMatchObject({ open: false, everOpened: false, pending: null });
    expect(s.getServerSnapshot()).toMatchObject({ open: false, everOpened: false, pending: null });
  });

  it('open() opens and remembers that the chat was opened once (the lazy chunk is mounted from then on)', () => {
    const s = createOpenStore();
    s.open();
    expect(s.getSnapshot()).toMatchObject({ open: true, everOpened: true, pending: null });
    s.close();
    expect(s.getSnapshot()).toMatchObject({ open: false, everOpened: true });
  });

  it('request(question) opens and holds the question; take() hands it out exactly once (StrictMode-safe)', () => {
    const s = createOpenStore();
    s.request('What has Alex built?');
    expect(s.getSnapshot()).toMatchObject({ open: true, pending: 'What has Alex built?' });
    // an effect that runs twice (React StrictMode) must not send twice
    expect([s.take(), s.take()]).toEqual(['What has Alex built?', null]);
    expect(s.getSnapshot().pending).toBeNull();
  });

  it('a second request while one is pending is ignored (double click on a chip sends once)', () => {
    const s = createOpenStore();
    s.request('first');
    s.request('first');
    s.request('second');
    expect(s.take()).toBe('first');
    expect(s.take()).toBeNull();
  });

  it('request() with no question (or only whitespace) just opens', () => {
    const s = createOpenStore();
    s.request();
    expect(s.getSnapshot()).toMatchObject({ open: true, pending: null });
    const t = createOpenStore();
    t.request('   ');
    expect(t.getSnapshot().pending).toBeNull();
  });

  it('every open()/request() bumps focusSeq, so "focus the input" re-runs even when already open', () => {
    const s = createOpenStore();
    const a = s.getSnapshot().focusSeq;
    s.open();
    const b = s.getSnapshot().focusSeq;
    s.open();
    const c = s.getSnapshot().focusSeq;
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
  });

  it('close() drops a question nobody took (the visitor closed before the chunk arrived)', () => {
    const s = createOpenStore();
    s.request('q');
    s.close();
    expect(s.take()).toBeNull();
  });

  it('notifies subscribers on change only, and unsubscribes', () => {
    const s = createOpenStore();
    const fn = vi.fn();
    const off = s.subscribe(fn);
    s.open();
    expect(fn).toHaveBeenCalledTimes(1);
    s.close();
    s.close(); // already closed: no change, no notification
    expect(fn).toHaveBeenCalledTimes(2);
    off();
    s.open();
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('getSnapshot is referentially stable between changes (useSyncExternalStore requires it)', () => {
    const s = createOpenStore();
    s.open();
    expect(s.getSnapshot()).toBe(s.getSnapshot());
  });

  it('remembers the opener element for the focus return', () => {
    const s = createOpenStore();
    const el = { id: 'x' } as unknown as HTMLElement;
    s.open(el);
    expect(s.getOpener()).toBe(el);
    s.open();
    expect(s.getOpener()).toBe(el); // an opener-less open (e.g. "go to chat") keeps the original
  });

  it('takeFocus() is true once per open()/request(): a remount of the panel (resize) must not steal the focus again', () => {
    const s = createOpenStore();
    expect(s.takeFocus()).toBe(false); // never opened
    s.open();
    expect([s.takeFocus(), s.takeFocus()]).toEqual([true, false]);
    s.open(); // "go to chat" while open: a new user action
    expect([s.takeFocus(), s.takeFocus()]).toEqual([true, false]);
  });
});
