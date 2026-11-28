// Every limit lives here; SQL functions take these as parameters.
export const LIMITS = {
  maxMessageChars: 1000, // reject longer messages
  nudgeAt: 3, // soft nudge, shown once on the 3rd message
  sessionMax: 5, // hard stop
  ipPerHour: 10, // per hashed IP
  ipPerDay: 20, // per hashed IP
  inFlightSeconds: 120, // one request at a time per session; longer than modelTotalTimeoutMs
  historyTurns: 24, // stored turns sent to the model
  spendCapUsd: 10, // per calendar month, UTC
  unansweredPerSession: 3, // max unanswered questions logged per session
  questionRetentionDays: 90, // saved questions, reviewed or not
  savedReplyChars: 2000, // of the reply kept with a saved question
  retentionDays: 7, // conversation history retention
  staleReservationMinutes: 10, // older open reservations are settled by the daily cron
  heartbeatMs: 5000, // SSE heartbeat interval
  clientTimeoutMs: 15000, // client treats this much silence as a dropped connection
  modelIdleTimeoutMs: 30000, // abort the turn after this long without streamed output
  markerFirstTextIdleTimeoutMs: 75000, // OpenAI and OpenRouter, before the first text: a reasoning model may think silently
  modelTotalTimeoutMs: 90000, // abort the turn after this long in total
  maxTokens: 4096, // max_tokens for the chat call (also the worst-case output in the spend reservation)
} as const;
