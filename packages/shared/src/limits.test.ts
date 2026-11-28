import { describe, expect, it } from 'vitest';
import { LIMITS } from './limits';

describe('LIMITS', () => {
  it('matches the agreed values', () => {
    expect(LIMITS).toEqual({
      maxMessageChars: 1000, // max message length
      nudgeAt: 3, // soft nudge, shown once
      sessionMax: 5, // hard stop
      ipPerHour: 10, // per hashed IP
      ipPerDay: 20, // per hashed IP
      inFlightSeconds: 120, // in-flight lock, longer than modelTotalTimeoutMs
      historyTurns: 24, // stored history sent to the model
      spendCapUsd: 10, // per calendar month, UTC
      unansweredPerSession: 3, // max logged unanswered questions per session
      questionRetentionDays: 90, // saved questions, reviewed or not
      savedReplyChars: 2000, // of the reply kept with a saved question
      retentionDays: 7, // conversation history retention
      staleReservationMinutes: 10, // stale spend reservations settled by cron
      heartbeatMs: 5000, // SSE heartbeat
      clientTimeoutMs: 15000, // client drops a silent connection
      modelIdleTimeoutMs: 30000, // no streamed output
      markerFirstTextIdleTimeoutMs: 75000, // marker providers, before the first text
      modelTotalTimeoutMs: 90000, // whole turn
      maxTokens: 4096,
    });
  });
});
