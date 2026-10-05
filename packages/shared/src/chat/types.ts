// Task 1.2 defines only ServerNotice (log.ts needs it). Task 1.3 adds ChatEvent, HandoffReason and StoredTurn to this file.
export type ServerNotice =
  | 'nudge'
  | 'session_limit'
  | 'spend_cap'
  | 'rate_limited'
  | 'too_long'
  | 'empty'
  | 'busy'
  | 'unavailable'
  | 'not_ready';
