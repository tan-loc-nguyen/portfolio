import { describe, expect, it } from 'vitest';
import type { ChatEvent, ServerNotice } from '@portfolio/shared';
import { announcementFor, repeatable, type AnnounceNow, type AnnounceSeen } from './announce';
import { chatReducer, initialState, type ChatAction, type ChatState, type UiMessage } from './chatReducer';
import { noticeCopy } from './notices';

const FIRST = 'Alex';
const ev = (event: ChatEvent): ChatAction => ({ type: 'event', event });
const done: ChatEvent = { type: 'done', complete: true, retryable: false, visitorMessages: 2 };
const notice = (kind: ServerNotice): ChatAction => ev({ type: 'notice', kind });
const PRIOR: UiMessage[] = [
  { id: 'u0', role: 'user', text: 'First question', citations: [], complete: true },
  { id: 'a0', role: 'assistant', text: 'The first answer, already heard.', citations: [], complete: true },
];

const view = (s: ChatState): AnnounceSeen & AnnounceNow => ({ status: s.status, nudge: s.nudge, notice: s.lastNotice, lastId: s.messages.at(-1)?.id, messages: s.messages, unavailableRetryable: s.unavailableRetryable });

/** What the live region says for the change `before` -> `after` (the same comparison ChatRoot makes). */
const said = (before: ChatState, after: ChatState) => announcementFor(view(before), view(after), FIRST);

describe('announcementFor: a turn that ends on a chat WITH a prior answer', () => {
  const streaming = () => chatReducer(initialState(PRIOR), { type: 'sent', text: 'Second?', userId: 'u1', assistantId: 'a1' });

  it.each(['busy', 'rate_limited', 'empty', 'too_long'] as const)('%s: only the notice, never the previous answer', (kind) => {
    const before = streaming();
    const after = [notice(kind), ev(done)].reduce(chatReducer, before);
    expect(after.messages.at(-1)?.text).toBe('The first answer, already heard.');
    expect(said(before, after)).toBe(noticeCopy(kind, FIRST).text);
  });

  it('a cancelled turn that dropped its placeholder announces nothing', () => {
    const before = streaming();
    expect(said(before, chatReducer(before, { type: 'cancelled' }))).toBeNull();
  });

  it('a new answer is announced', () => {
    const before = streaming();
    const after = [ev({ type: 'text', text: 'The second answer.' }), ev(done)].reduce(chatReducer, before);
    expect(said(before, after)).toBe('The second answer.');
  });

  it('a partial answer cut off mid-stream is announced with the unavailable notice', () => {
    const before = streaming();
    const after = [ev({ type: 'text', text: 'Half an' }), notice('unavailable'), { type: 'failed', retryable: true } as const].reduce(chatReducer, before);
    expect(said(before, after)).toBe(`Half an ${noticeCopy('unavailable', FIRST, { retryable: true }).text}`);
  });
});

describe('announcementFor: first turn', () => {
  it('announces the answer and the nudge once', () => {
    const before = chatReducer(initialState(), { type: 'sent', text: 'Q?', userId: 'u1', assistantId: 'a1' });
    const after = [ev({ type: 'text', text: 'Answer.' }), notice('nudge'), ev(done)].reduce(chatReducer, before);
    expect(said(before, after)).toBe(`Answer. ${noticeCopy('nudge', FIRST).text}`);
  });
});

describe('repeatable', () => {
  it('changes the text only for an identical repeat, and alternates', () => {
    const once = repeatable('', 'Busy.');
    expect(once).toBe('Busy.');
    const twice = repeatable(once, 'Busy.');
    expect(twice).not.toBe(once);
    expect(twice.replace('\u200b', '')).toBe('Busy.');
    expect(repeatable(twice, 'Busy.')).toBe('Busy.');
    expect(repeatable(twice, 'Other.')).toBe('Other.');
  });
});
