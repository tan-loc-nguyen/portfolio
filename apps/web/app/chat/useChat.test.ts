import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useChat } from './useChat';

describe('useChat (server render: no DOM here, the logic is tested through ChatController)', () => {
  it('renders an idle, empty chat from the server snapshot and exposes the actions', () => {
    let seen: ReturnType<typeof useChat> | undefined;
    function Probe() {
      seen = useChat('https://fn.example/chat?forceFunctionRegion=eu-west-1');
      return createElement('p', null, seen.status);
    }
    expect(renderToString(createElement(Probe))).toContain('idle');
    expect(seen).toMatchObject({ status: 'idle', messages: [], handoff: false, nudge: false, lastNotice: null, unavailableRetryable: false });
    expect(typeof seen!.send).toBe('function');
    expect(typeof seen!.retry).toBe('function');
    expect(typeof seen!.cancel).toBe('function');
  });

  afterEach(() => vi.unstubAllEnvs());

  it('defaults the endpoint to the build env (VITE_FUNCTIONS_URL) without throwing when it is unset', () => {
    vi.stubEnv('VITE_FUNCTIONS_URL', '');
    function Probe() {
      useChat();
      return null;
    }
    expect(() => renderToString(createElement(Probe))).not.toThrow();
  });
});
