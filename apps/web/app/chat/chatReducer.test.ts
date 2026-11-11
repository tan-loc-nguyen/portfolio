import { describe, expect, it } from 'vitest';
import type { ChatEvent, ServerNotice } from '@portfolio/shared';
import { chatReducer, initialState, type ChatAction, type ChatState, type UiMessage } from './chatReducer';

const cite = (n: number, slug = 'experience-acme'): Extract<ChatEvent, { type: 'citation' }> => ({
  type: 'citation',
  n,
  slug,
  anchor: slug,
  citedText: `cited ${n}`,
});
const done = (complete = true, retryable = false, visitorMessages = 1): ChatEvent => ({ type: 'done', complete, retryable, visitorMessages });
const notice = (kind: ServerNotice): ChatEvent => ({ type: 'notice', kind });
const text = (t: string): ChatEvent => ({ type: 'text', text: t });

const run = (state: ChatState, ...actions: ChatAction[]) => actions.reduce(chatReducer, state);
const ev = (event: ChatEvent): ChatAction => ({ type: 'event', event });
const sent = (q = 'Q?', n = 1): ChatAction => ({ type: 'sent', text: q, userId: `u${n}`, assistantId: `a${n}` });
const streaming = (q = 'Q?') => run(initialState(), sent(q));
const last = (s: ChatState) => s.messages[s.messages.length - 1]!;

describe('initialState', () => {
  it('starts idle and empty', () => {
    expect(initialState()).toMatchObject({ messages: [], status: 'idle', lastNotice: null, handoff: false, handoffReason: null, nudge: false, unavailableRetryable: false, lastQuestion: null });
  });

  it('takes the last restored visitor message as lastQuestion', () => {
    const msgs: UiMessage[] = [
      { id: '1', role: 'user', text: 'first', citations: [], complete: true },
      { id: '2', role: 'assistant', text: 'a', citations: [], complete: true },
      { id: '3', role: 'user', text: 'second', citations: [], complete: true },
    ];
    expect(initialState(msgs).lastQuestion).toBe('second');
  });

  it('takes the restored cards, and the nudge flag follows a restored nudge card', () => {
    const msgs: UiMessage[] = [
      { id: 'u', role: 'user', text: 'q', citations: [], complete: true },
      { id: 'a', role: 'assistant', text: 'x', citations: [], complete: true },
    ];
    const card = { turnId: 'a', userId: 'u', afterId: 'a', question: 'q' } as const;
    expect(initialState(msgs, null, [{ ...card, kind: 'handoff' }])).toMatchObject({ cards: [{ turnId: 'a', kind: 'handoff' }], nudge: false });
    expect(initialState(msgs, null, [{ ...card, kind: 'nudge' }]).nudge).toBe(true);
  });

  it('a restored session_limit gets the fabricated card only when none sits under the last message', () => {
    const msgs: UiMessage[] = [
      { id: 'u', role: 'user', text: 'q', citations: [], complete: true },
      { id: 'a', role: 'assistant', text: 'x', citations: [], complete: true },
    ];
    expect(initialState(msgs, 'session_limit', []).cards).toMatchObject([{ turnId: 'restored', afterId: 'a' }]);
    const under = { turnId: 'a', userId: 'u', afterId: 'a', question: 'q', kind: 'notice' } as const;
    expect(initialState(msgs, 'session_limit', [under]).cards).toEqual([under]);
    const earlier = { ...under, turnId: 'a0', afterId: 'u' };
    expect(initialState(msgs, 'session_limit', [earlier]).cards.map((c) => c.turnId)).toEqual(['a0', 'restored']);
  });
});

describe('sent', () => {
  it('appends the question and an empty incomplete assistant message and starts streaming', () => {
    const s = streaming('Hello');
    expect(s.status).toBe('streaming');
    expect(s.lastQuestion).toBe('Hello');
    expect(s.messages).toEqual([
      { id: 'u1', role: 'user', text: 'Hello', citations: [], complete: true },
      { id: 'a1', role: 'assistant', text: '', citations: [], complete: false },
    ]);
  });

  it('clears the previous notice and the retry flag but keeps handoff and nudge for the session', () => {
    let s = run(streaming(), ev(notice('nudge')), ev({ type: 'handoff', reason: 'judgement' }), ev(notice('unavailable')), ev(done(false, true)));
    expect(s.unavailableRetryable).toBe(true);
    s = run(s, sent('again', 2));
    expect(s).toMatchObject({ lastNotice: null, unavailableRetryable: false, handoff: true, handoffReason: 'judgement', nudge: true });
  });
});

describe('events', () => {
  it('text appends to the current assistant message in order', () => {
    const s = run(streaming(), ev(text('Alex ')), ev(text('worked')), ev(text(' there.')));
    expect(last(s)).toMatchObject({ role: 'assistant', text: 'Alex worked there.', complete: false });
    expect(s.status).toBe('streaming');
  });

  it('citation appends and dedupes by n', () => {
    const s = run(streaming(), ev(text('a')), ev(cite(1)), ev(cite(1)), ev(cite(2)), ev(cite(1, 'other')));
    expect(last(s).citations.map((c) => c.n)).toEqual([1, 2]);
    expect(last(s).citations[0]!.slug).toBe('experience-acme');
  });

  it('citation dedupe is per message', () => {
    const s = run(streaming(), ev(text('a')), ev(cite(1)), ev(done()), sent('q2', 2), ev(text('b')), ev(cite(1)));
    expect(last(s).citations).toHaveLength(1);
    expect(s.messages[1]!.citations).toHaveLength(1);
  });

  it('handoff sets the flag and keeps the reason', () => {
    const s = run(streaming(), ev(text('x')), ev({ type: 'handoff', reason: 'not_in_corpus' }));
    expect(s.handoff).toBe(true);
    expect(s.handoffReason).toBe('not_in_corpus');
    expect(run(s, ev({ type: 'handoff', reason: 'safety_net' })).handoffReason).toBe('safety_net');
  });

  it('done complete=true marks the answer complete and goes idle', () => {
    const s = run(streaming(), ev(text('answer')), ev(done()));
    expect(last(s)).toMatchObject({ text: 'answer', complete: true });
    expect(s.status).toBe('idle');
    expect(s.unavailableRetryable).toBe(false);
  });

  it('done complete=false keeps the partial text and marks it incomplete', () => {
    const s = run(streaming(), ev(text('part')), ev(notice('unavailable')), ev(done(false, true)));
    expect(last(s)).toMatchObject({ text: 'part', complete: false });
    expect(s.status).toBe('idle');
    expect(s.lastNotice).toBe('unavailable');
    expect(s.unavailableRetryable).toBe(true);
  });

  it('unavailableRetryable follows done.retryable, only together with the unavailable notice', () => {
    expect(run(streaming(), ev(notice('unavailable')), ev(done(false, false))).unavailableRetryable).toBe(false);
    expect(run(streaming(), ev(done(false, true))).unavailableRetryable).toBe(false);
  });

  it('everything after done is ignored', () => {
    const s = run(streaming(), ev(text('a')), ev(done()), ev(text('late')), ev(cite(9)), ev({ type: 'handoff', reason: 'judgement' }), ev(notice('session_limit')), ev(done(false)));
    expect(last(s)).toMatchObject({ text: 'a', complete: true, citations: [] });
    expect(s).toMatchObject({ handoff: false, lastNotice: null, status: 'idle' });
  });

  it('events with no open turn are ignored', () => {
    const s = initialState();
    expect(run(s, ev(text('x')), ev(notice('busy')))).toEqual(s);
  });

  it('ordering: text, citation, text keeps the citation list and the text intact', () => {
    const s = run(streaming(), ev(text('a')), ev(cite(1)), ev(text('b')), ev(cite(2)), ev(done()));
    expect(last(s)).toMatchObject({ text: 'ab', complete: true });
    expect(last(s).citations.map((c) => c.n)).toEqual([1, 2]);
  });
});

describe('notices', () => {
  it('nudge sets the flag once, leaves lastNotice alone and does not stop the answer', () => {
    const s = run(streaming(), ev(text('a')), ev(notice('nudge')), ev(notice('nudge')));
    expect(s).toMatchObject({ nudge: true, lastNotice: null, status: 'streaming' });
    expect(run(s, ev(done())).nudge).toBe(true);
  });

  it.each(['session_limit', 'spend_cap'] as const)('%s closes the chat (it stays closed after done)', (kind) => {
    let s = run(streaming(), ev(notice(kind)));
    expect(s).toMatchObject({ status: 'closed', lastNotice: kind });
    s = run(s, ev(done(false, false, 12)));
    expect(s).toMatchObject({ status: 'closed', lastNotice: kind });
    // the visitor's question stays; the empty assistant placeholder goes
    expect(s.messages.map((m) => m.role)).toEqual(['user']);
  });

  it('rate_limited does not close: the visitor can try again later', () => {
    const s = run(streaming(), ev(notice('rate_limited')), ev(done(false)));
    expect(s).toMatchObject({ status: 'idle', lastNotice: 'rate_limited' });
  });

  it.each(['busy', 'rate_limited', 'too_long', 'empty'] as const)('%s drops the unprocessed question and the placeholder, keeps lastQuestion', (kind) => {
    const s = run(streaming('my question'), ev(notice(kind)), ev(done(false)));
    expect(s.messages).toEqual([]);
    expect(s).toMatchObject({ status: 'idle', lastNotice: kind, lastQuestion: 'my question' });
  });

  it('busy keeps earlier conversation intact', () => {
    let s = run(streaming('q1'), ev(text('a1')), ev(done()));
    s = run(s, sent('q2', 2), ev(notice('busy')), ev(done(false)));
    expect(s.messages.map((m) => m.text)).toEqual(['q1', 'a1']);
    expect(s.status).toBe('idle');
  });

  it('not_ready goes idle, keeps the question, no placeholder', () => {
    const s = run(streaming(), ev(notice('not_ready')), ev(done(false)));
    expect(s).toMatchObject({ status: 'idle', lastNotice: 'not_ready' });
    expect(s.messages.map((m) => m.role)).toEqual(['user']);
  });

  it('unavailable with no text drops only the placeholder (the retry replaces the question)', () => {
    const s = run(streaming('q'), ev(notice('unavailable')), ev(done(false, true)));
    expect(s.messages.map((m) => m.role)).toEqual(['user']);
    expect(s).toMatchObject({ status: 'idle', lastNotice: 'unavailable', unavailableRetryable: true });
  });

  it('the last notice wins', () => {
    const s = run(streaming(), ev(notice('busy')), ev(notice('unavailable')));
    expect(s.lastNotice).toBe('unavailable');
  });
});

describe('local actions', () => {
  it('failed (timeout, network, truncated stream): partial text kept incomplete, unavailable notice', () => {
    const s = run(streaming(), ev(text('part')), { type: 'failed', retryable: true });
    expect(last(s)).toMatchObject({ text: 'part', complete: false });
    expect(s).toMatchObject({ status: 'idle', lastNotice: 'unavailable', unavailableRetryable: true });
  });

  it('failed with no text drops the placeholder', () => {
    const s = run(streaming(), { type: 'failed', retryable: false });
    expect(s.messages.map((m) => m.role)).toEqual(['user']);
    expect(s).toMatchObject({ lastNotice: 'unavailable', unavailableRetryable: false });
  });

  it('failed after a closing notice stays closed and keeps that notice', () => {
    const s = run(streaming(), ev(notice('session_limit')), { type: 'failed', retryable: true });
    expect(s).toMatchObject({ status: 'closed', lastNotice: 'session_limit', unavailableRetryable: false });
  });

  it('failed with no open turn is ignored', () => {
    const s = run(streaming(), ev(done()));
    expect(run(s, { type: 'failed', retryable: true })).toEqual(s);
  });

  it('cancelled: partial text kept incomplete, back to idle, no notice', () => {
    const s = run(streaming(), ev(text('part')), { type: 'cancelled' });
    expect(last(s)).toMatchObject({ text: 'part', complete: false });
    expect(s).toMatchObject({ status: 'idle', lastNotice: null, unavailableRetryable: false });
  });

  it('cancelled while closed stays closed; cancelled with nothing open is a no-op', () => {
    expect(run(streaming(), ev(notice('spend_cap')), { type: 'cancelled' }).status).toBe('closed');
    const idle = initialState();
    expect(run(idle, { type: 'cancelled' })).toEqual(idle);
  });

  it('blocked (too long, local): sets the notice without touching messages or status', () => {
    const base = run(streaming(), ev(done()));
    const s = run(base, { type: 'blocked', kind: 'too_long' });
    expect(s).toMatchObject({ lastNotice: 'too_long', status: 'idle', messages: base.messages });
  });

  it('retry_reset removes the failed exchange (last question and its answer)', () => {
    let s = run(streaming('q1'), ev(text('a1')), ev(done()));
    s = run(s, sent('q2', 2), ev(text('part')), { type: 'failed', retryable: true });
    s = run(s, { type: 'retry_reset' });
    expect(s.messages.map((m) => m.text)).toEqual(['q1', 'a1']);
    expect(s).toMatchObject({ lastNotice: null, unavailableRetryable: false });
  });

  it('retry_reset with only the question (placeholder already dropped) removes it', () => {
    let s = run(streaming('q1'), { type: 'failed', retryable: true });
    s = run(s, { type: 'retry_reset' });
    expect(s.messages).toEqual([]);
  });
});
