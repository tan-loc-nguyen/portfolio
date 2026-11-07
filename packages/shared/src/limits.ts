// Every limit lives here (D32); SQL functions take these as parameters.
export const LIMITS = {
  maxMessageChars: 1000, // D18: reject longer messages
  nudgeAt: 6, // D16 case 2b: soft nudge, shown once on the 6th message (D32)
  sessionMax: 12, // D16 case 2c: hard stop
  ipPerHour: 20, // D18: per hashed IP
  ipPerDay: 50, // D18: per hashed IP
  inFlightSeconds: 120, // D32: one request at a time per session; longer than modelTotalTimeoutMs
  historyTurns: 24, // D30: stored turns sent to the model
  spendCapUsd: 10, // D18: per calendar month, UTC
  unansweredPerSession: 3, // D17: max unanswered questions logged per session
  retentionDays: 7, // D30: conversation history retention
  staleReservationMinutes: 10, // D32: older open reservations are settled by the daily cron
  heartbeatMs: 5000, // D32: SSE heartbeat interval
  clientTimeoutMs: 15000, // D32: client treats this much silence as a dropped connection
  modelIdleTimeoutMs: 30000, // D32: abort the turn after this long without streamed output
  modelTotalTimeoutMs: 90000, // D32: abort the turn after this long in total
  maxTokens: 4096, // max_tokens for the chat call (also the worst-case output in the spend reservation)
} as const;
