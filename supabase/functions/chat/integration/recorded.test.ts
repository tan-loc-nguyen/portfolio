// The transcripts `pnpm record:sse` writes for the web e2e tests (Task 8.2) must stay valid chat events. Plain test (no
// Supabase needed): it only reads the committed files.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ChatEventSchema, LIMITS } from '@portfolio/shared/chat';
import type { ChatEvent } from '@portfolio/shared/chat';

const read = (name: string): { text: string; events: ChatEvent[] } => {
  const text = readFileSync(fileURLToPath(new URL(`../../../../apps/web/e2e/fixtures/${name}.sse`, import.meta.url)), 'utf8');
  const frames = text.split('\n\n');
  expect(frames.pop()).toBe(''); // every frame ends with a blank line
  expect(frames.every((frame) => frame.startsWith('data: ') && !frame.includes('\n'))).toBe(true);
  return { text, events: frames.map((frame) => ChatEventSchema.parse(JSON.parse(frame.slice('data: '.length)))) };
};

describe('recorded SSE transcripts (apps/web/e2e/fixtures)', () => {
  it('cited-answer: text and citations, then done{complete:true}', () => {
    const { events } = read('cited-answer');
    expect(events.some((e) => e.type === 'text')).toBe(true);
    expect(events.some((e) => e.type === 'citation')).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'done', complete: true, retryable: false, visitorMessages: 1 });
  });

  it('handoff: the not_in_corpus card, then done', () => {
    const { events } = read('handoff');
    expect(events).toContainEqual({ type: 'handoff', reason: 'not_in_corpus' });
    expect(events.at(-1)).toMatchObject({ type: 'done', complete: true });
  });

  it('session-limit: only the session_limit notice and done', () => {
    const { events } = read('session-limit');
    expect(events).toEqual([
      { type: 'notice', kind: 'session_limit' },
      { type: 'done', complete: false, retryable: false, visitorMessages: LIMITS.sessionMax },
    ]);
  });

  it('contain no heartbeat comments or timestamps', () => {
    for (const name of ['cited-answer', 'handoff', 'session-limit']) expect(read(name).text).not.toMatch(/^:|\d{4}-\d{2}-\d{2}T/m);
  });
});
