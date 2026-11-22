import { describe, expect, it } from 'vitest';
import { LIMITS } from './limits';

describe('LIMITS', () => {
  it('matches the spec values', () => {
    expect(LIMITS).toEqual({
      maxMessageChars: 1000, // D18: max message length
      nudgeAt: 3, // D16 case 2b, shown once (D32)
      sessionMax: 5, // D16 case 2c: hard stop
      ipPerHour: 10, // D18: per hashed IP
      ipPerDay: 20, // D18: per hashed IP
      inFlightSeconds: 120, // D32: in-flight lock, longer than modelTotalTimeoutMs
      historyTurns: 24, // D30: stored history sent to the model
      spendCapUsd: 10, // D18: per calendar month, UTC
      unansweredPerSession: 3, // D17: max logged unanswered questions per session
      retentionDays: 7, // D30: conversation history retention
      staleReservationMinutes: 10, // D32: stale spend reservations settled by cron
      heartbeatMs: 5000, // D32: SSE heartbeat
      clientTimeoutMs: 15000, // D32: client drops a silent connection
      modelIdleTimeoutMs: 30000, // D32: no streamed output
      markerFirstTextIdleTimeoutMs: 75000, // marker providers, before the first text
      modelTotalTimeoutMs: 90000, // D32: whole turn
      maxTokens: 4096,
    });
  });
});
