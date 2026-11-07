import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Citation, UiMessage } from './chatReducer';
import { ChatContext, type ChatApi } from './ChatContext';
import { Message } from './Message';

const cite = (n: number, anchor: string | null, slug: string): Citation => ({ type: 'citation', n, slug, anchor, citedText: `text ${n}` });
const message = (citations: Citation[]): UiMessage => ({ id: 'm1', role: 'assistant', text: 'An answer.', citations, complete: true });

// Message only reads these three from the context
const api = { goToCitation: () => true, openQuote: null, toggleQuote: () => {} } as unknown as ChatApi;
const render = (m: UiMessage) => renderToStaticMarkup(h(ChatContext.Provider, { value: api }, h(Message, { message: m, streaming: false })));
const onPage = (...ids: string[]) => vi.stubGlobal('document', { getElementById: (id: string) => (ids.includes(id) ? {} : null) });

afterEach(() => vi.unstubAllGlobals());

describe('Message sources', () => {
  it('shows one numbered chip per page section, labelled and keyed by the kept citation', () => {
    onPage('exp-acme', 'proj-x');
    const out = render(message([cite(1, 'exp-acme', 'acme'), cite(2, 'exp-acme', 'acme'), cite(3, 'proj-x', 'x'), cite(4, 'exp-acme', 'acme')]));
    expect(out.match(/class="px-corners chat-cite"/g)).toHaveLength(2);
    expect(out).toContain('>[1]</button>');
    expect(out).toContain('>[2]</button>');
    expect(out).not.toContain('[3]');
    expect(out).toContain('data-cite-key="m1:1"');
    expect(out).toContain('data-cite-key="m1:3"');
    expect(out).not.toContain('data-cite-key="m1:2"');
    expect(out).toContain('aria-label="Source 1: acme"');
    expect(out).toContain('aria-label="Source 2: x"');
  });

  it('sources without a place on the page stay separate disclosure buttons', () => {
    onPage('exp-acme');
    const out = render(message([cite(1, null, 'a'), cite(2, null, 'a'), cite(3, 'gone', 'a'), cite(4, 'exp-acme', 'a'), cite(5, 'exp-acme', 'a')]));
    expect(out.match(/chat-cite/g)).toHaveLength(4);
    expect(out.match(/aria-expanded="false"/g)).toHaveLength(3);
    expect(out).toContain('>[4]</button>');
  });

  it('no citations, no list', () => {
    onPage();
    expect(render(message([]))).not.toContain('chat-sources');
  });
});
