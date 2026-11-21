-- Task 2.2 (D16, D17, D18, D30, D32): chat sessions, messages, rate limits, unanswered log, retention.
--
-- The numbers below are the values of LIMITS in packages/shared/src/limits.ts, which the Edge
-- Function passes as parameters (none is a default in SQL):
--   sessionMax 12, nudgeAt 6, ipPerHour 20, ipPerDay 50, inFlightSeconds 120,
--   historyTurns 24, unansweredPerSession 3, retentionDays 7.
-- pg_temp.bt() / pg_temp.adm() below are the only places that spell them out for the
-- begin_turn / admit_message calls; keep them in sync with LIMITS.
--
-- Time: the whole file runs in one transaction, so now() is fixed. Window rollover is therefore
-- tested by seeding counter rows of earlier windows, not by waiting.
begin;
set local client_min_messages = warning; -- quiet "extension already exists" notice
create extension if not exists pgtap with schema extensions;
set local client_min_messages = notice;
select plan(120);

-- Not UTC on purpose: the windows must come from UTC date_trunc, not the session time zone.
set local timezone = 'Pacific/Kiritimati';

-- ------------------------------------------------------------------ helpers
create function pg_temp.sid(n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;

-- begin_turn / admit_message with LIMITS.
create function pg_temp.bt(s uuid, ip text) returns jsonb language plpgsql as
  $$ begin return public.begin_turn(s, ip, 12, 6, 20, 50, 120, 24); end $$;
create function pg_temp.adm(s uuid, ip text) returns jsonb language plpgsql as
  $$ begin return public.admit_message(s, ip, 12, 6, 20, 50, 120); end $$;

-- A complete visitor message: begin_turn, then finish_message (releases the in-flight lock).
create function pg_temp.turn(s uuid, ip text) returns jsonb language plpgsql as
$$
declare r jsonb;
begin
  r := pg_temp.bt(s, ip);
  perform public.finish_message(s);
  return r;
end;
$$;

-- Start of the current UTC hour / day, computed without date_trunc's zone argument.
create function pg_temp.utc_hour() returns timestamptz language sql as
  $$ select date_trunc('hour', now() at time zone 'UTC') at time zone 'UTC' $$;
create function pg_temp.utc_day() returns timestamptz language sql as
  $$ select date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' $$;

-- ---------------------------------------------------------------- structure
select has_table('public', 'chat_sessions', 'chat_sessions exists');
select has_table('public', 'chat_messages', 'chat_messages exists');
select has_table('public', 'rate_counters', 'rate_counters exists');
select has_table('public', 'unanswered_questions', 'unanswered_questions exists');
select is(
  (select count(*) from pg_class
    where oid in ('public.chat_sessions'::regclass, 'public.chat_messages'::regclass,
                  'public.rate_counters'::regclass, 'public.unanswered_questions'::regclass)
      and relrowsecurity),
  4::bigint,
  'RLS is enabled on all four tables'
);
select is(
  (select count(*) from pg_policies
    where schemaname = 'public'
      and tablename in ('chat_sessions', 'chat_messages', 'rate_counters', 'unanswered_questions')),
  0::bigint,
  'the four tables have no policies'
);
select col_is_pk('public', 'rate_counters', array['ip_hash', 'bucket', 'window_start'], 'rate_counters is keyed by (ip_hash, bucket, window_start)');
select has_index('public', 'chat_messages', 'chat_messages_session_created_idx', array['session_id', 'created_at'], 'index chat_messages(session_id, created_at)');
select has_index('public', 'chat_sessions', 'chat_sessions_created_idx', array['created_at'], 'index chat_sessions(created_at)');
select has_index('public', 'unanswered_questions', 'unanswered_questions_session_idx', array['session_id'], 'index unanswered_questions(session_id)');
select is(
  (select pg_get_indexdef(indexrelid) from pg_index where indexrelid = 'public.unanswered_questions_new_question_key'::regclass),
  'CREATE UNIQUE INDEX unanswered_questions_new_question_key ON public.unanswered_questions USING btree (question) WHERE (status = ''new''::text)',
  'unique (question) where status = new'
);

-- ----------------------------------------------- not_ready: nothing is counted
-- A draft exists but no version is active yet.
insert into public.corpus_versions (id, note) values ('00000000-0000-0000-0000-0000000000a1', 'to be active');
select is(
  pg_temp.bt(pg_temp.sid(1), 'ip-nr'),
  '{"allowed": false, "notice": "not_ready"}'::jsonb,
  'begin_turn without an active corpus version returns not_ready'
);
select is((select count(*) from public.chat_sessions), 0::bigint, 'not_ready creates no session (so visitor_messages stays 0)');
select is((select count(*) from public.rate_counters), 0::bigint, 'not_ready leaves the rate counters unchanged');
-- A session that already has messages must not be counted either.
insert into public.chat_sessions (id, ip_hash, visitor_messages) values (pg_temp.sid(2), 'ip-nr', 3);
select is(
  pg_temp.bt(pg_temp.sid(2), 'ip-nr')->>'notice', 'not_ready',
  'not_ready for an existing session too'
);
select is((select visitor_messages from public.chat_sessions where id = pg_temp.sid(2)), 3, 'not_ready leaves visitor_messages unchanged');
select is((select in_flight_until from public.chat_sessions where id = pg_temp.sid(2)), null, 'not_ready takes no in-flight lock');
select is((select count(*) from public.rate_counters), 0::bigint, 'still no rate counters after not_ready on an existing session');
delete from public.chat_sessions;

-- Make the draft the active version.
do $$
begin
  insert into public.corpus_documents (version_id, slug, type, title, body)
    values ('00000000-0000-0000-0000-0000000000a1', 'profile', 'profile', 'Profile', 'body');
  perform public.record_eval_pass(
    '00000000-0000-0000-0000-0000000000a1',
    (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000a1'),
    '{}', repeat('0', 64), 'full', '{c}');
  perform public.activate_corpus_version('00000000-0000-0000-0000-0000000000a1');
end;
$$;

-- ------------------------------------------------------- the first message
select is(
  pg_temp.bt(pg_temp.sid(3), 'ip-first'),
  jsonb_build_object(
    'allowed', true,
    'visitor_messages', 1,
    'nudge', false,
    'version_id', '00000000-0000-0000-0000-0000000000a1',
    'history', '[]'::jsonb),
  'begin_turn admits the first message: count 1, no nudge, active version id, empty history'
);
select is((select ip_hash from public.chat_sessions where id = pg_temp.sid(3)), 'ip-first', 'the session stores the ip hash');
select is(
  (select in_flight_until from public.chat_sessions where id = pg_temp.sid(3)),
  now() + interval '120 seconds',
  'an admitted message takes the in-flight lock for p_in_flight_seconds'
);
select is(
  (select array_agg(bucket || ':' || count order by bucket) from public.rate_counters where ip_hash = 'ip-first'),
  array['day:1', 'hour:1'],
  'one hour and one day counter, each at 1'
);
select is(
  (select array_agg(bucket || ':' || (window_start = case bucket when 'hour' then pg_temp.utc_hour() else pg_temp.utc_day() end)::text order by bucket)
     from public.rate_counters where ip_hash = 'ip-first'),
  array['day:true', 'hour:true'],
  'windows start at the UTC hour / UTC day (not the session time zone)'
);

-- ------------------------------------------------- in-flight lock (D32 busy)
select is(
  pg_temp.adm(pg_temp.sid(3), 'ip-first'),
  '{"allowed": false, "notice": "busy"}'::jsonb,
  'a second admit while the first is in flight returns busy'
);
select is(
  pg_temp.bt(pg_temp.sid(3), 'ip-first')->>'notice', 'busy',
  'begin_turn returns busy too'
);
select is((select visitor_messages from public.chat_sessions where id = pg_temp.sid(3)), 1, 'busy does not count a visitor message');
select is(
  (select in_flight_until from public.chat_sessions where id = pg_temp.sid(3)),
  now() + interval '120 seconds',
  'busy leaves the running request''s in_flight_until unchanged'
);
select is(
  (select array_agg(count order by bucket) from public.rate_counters where ip_hash = 'ip-first'),
  array[1, 1],
  'busy does not consume the hour/day counters'
);
select lives_ok($$select public.finish_message('00000000-0000-0000-0000-000000000003')$$, 'finish_message runs');
select is((select in_flight_until from public.chat_sessions where id = pg_temp.sid(3)), null, 'finish_message clears the in-flight lock');
select is(
  pg_temp.bt(pg_temp.sid(3), 'ip-first')->>'visitor_messages', '2',
  'after finish_message the next message is allowed (count 2)'
);
-- Expired lock: in_flight_until in the past no longer blocks.
update public.chat_sessions set in_flight_until = now() - interval '1 second' where id = pg_temp.sid(3);
select is(pg_temp.bt(pg_temp.sid(3), 'ip-first')->>'visitor_messages', '3', 'an expired in-flight lock does not block');
-- Boundary: a lock that ends exactly now is over (the check is in_flight_until > now()).
update public.chat_sessions set in_flight_until = now() where id = pg_temp.sid(3);
select is(pg_temp.bt(pg_temp.sid(3), 'ip-first')->>'visitor_messages', '4', 'a lock ending exactly now does not block');
select lives_ok($$select public.finish_message('00000000-0000-0000-0000-0000000000ff')$$, 'finish_message on an unknown session is a no-op');

-- ----------------------------------------------------- session limit (12)
select is(
  (select count(*) from generate_series(1, 12) g where (pg_temp.turn(pg_temp.sid(4), 'ip-s')->>'allowed')::boolean),
  12::bigint,
  'twelve messages in one session are allowed (12th is exactly at the limit)'
);
select is(
  pg_temp.bt(pg_temp.sid(4), 'ip-s'),
  '{"allowed": false, "notice": "session_limit"}'::jsonb,
  'the 13th message returns session_limit'
);
select is((select visitor_messages from public.chat_sessions where id = pg_temp.sid(4)), 12, 'session_limit does not count a message');
select is(
  (select array_agg(bucket || ':' || count order by bucket) from public.rate_counters where ip_hash = 'ip-s'),
  array['day:12', 'hour:12'],
  'session_limit does not consume the hour/day counters'
);
select is((select in_flight_until from public.chat_sessions where id = pg_temp.sid(4)), null, 'session_limit takes no in-flight lock');

-- ------------------------------------------------------------ nudge (6th)
select is(
  (select count(*) from generate_series(1, 4) g where (pg_temp.turn(pg_temp.sid(5), 'ip-n')->>'nudge')::boolean),
  0::bigint,
  'no nudge on messages 1 to 4'
);
select is(pg_temp.turn(pg_temp.sid(5), 'ip-n')->>'nudge', 'false', 'nudge is false on the 5th message');
select is(pg_temp.turn(pg_temp.sid(5), 'ip-n'), jsonb_build_object(
    'allowed', true, 'visitor_messages', 6, 'nudge', true,
    'version_id', '00000000-0000-0000-0000-0000000000a1', 'history', '[]'::jsonb),
  'nudge is true on the 6th message');
select is(pg_temp.turn(pg_temp.sid(5), 'ip-n')->>'nudge', 'false', 'nudge is false on the 7th message');

-- ------------------------------------------- per-IP hour limit (20), D18
select is(
  (select count(*) from generate_series(1, 20) g
    where (pg_temp.turn(pg_temp.sid(100 + g), 'ip-r')->>'allowed')::boolean),
  20::bigint,
  'twenty messages in an hour from one ip hash across twenty sessions are allowed'
);
select is(
  pg_temp.bt(pg_temp.sid(121), 'ip-r'),
  '{"allowed": false, "notice": "rate_limited"}'::jsonb,
  'the 21st message in an hour from the same ip hash (new session) returns rate_limited'
);
select is(
  (select array_agg(bucket || ':' || count order by bucket) from public.rate_counters where ip_hash = 'ip-r'),
  array['day:20', 'hour:20'],
  'a rate_limited request does not increment either counter'
);
select is((select count(*) from public.chat_sessions where id = pg_temp.sid(121)), 0::bigint, 'a rate_limited request does not leave a new session row behind');
select is(pg_temp.bt(pg_temp.sid(101), 'ip-r')->>'notice', 'rate_limited', 'an existing session is rate_limited too');
select is((select visitor_messages from public.chat_sessions where id = pg_temp.sid(101)), 1, 'rate_limited does not count a visitor message');
select is((select in_flight_until from public.chat_sessions where id = pg_temp.sid(101)), null, 'rate_limited takes no in-flight lock');
select is(pg_temp.bt(pg_temp.sid(122), 'ip-other')->>'allowed', 'true', 'another ip hash is not affected');

-- -------------------------------------------- per-IP day limit (50), D18
-- Hour limit lifted (1000) so only the day counter can stop it.
select is(
  (select count(*) from generate_series(1, 50) g
    where (public.admit_message(pg_temp.sid(200 + g), 'ip-d', 12, 6, 1000, 50, 120)->>'allowed')::boolean),
  50::bigint,
  'fifty messages in a day from one ip hash are allowed'
);
select is(
  public.admit_message(pg_temp.sid(251), 'ip-d', 12, 6, 1000, 50, 120),
  '{"allowed": false, "notice": "rate_limited"}'::jsonb,
  'the 51st message in a day returns rate_limited'
);
select is(
  (select array_agg(bucket || ':' || count order by bucket) from public.rate_counters where ip_hash = 'ip-d'),
  array['day:50', 'hour:50'],
  'a request refused by the day limit does not consume the hour counter'
);

-- ----------------------------------------------------- window rollover
-- Counters of earlier windows are full; the current windows are fresh.
insert into public.rate_counters (ip_hash, bucket, window_start, count) values
  ('ip-w', 'hour', pg_temp.utc_hour() - interval '1 hour', 20),
  ('ip-w', 'day',  pg_temp.utc_day()  - interval '1 day',   50);
select is(pg_temp.adm(pg_temp.sid(300), 'ip-w')->>'allowed', 'true', 'full counters of the previous hour and day do not block');
select is(
  (select array_agg(bucket || ':' || count order by bucket, window_start) from public.rate_counters where ip_hash = 'ip-w'),
  array['day:50', 'day:1', 'hour:20', 'hour:1'],
  'a new window row is created; the old rows are untouched'
);

-- ------------------------------------------- parameters fail closed
select throws_ok(
  $$select public.begin_turn('00000000-0000-0000-0000-000000000400', 'ip-p', null, 6, 20, 50, 120, 24)$$,
  'P0001', 'invalid limit parameters', 'a null limit is rejected (it must not disable a limit)'
);
select throws_ok(
  $$select public.admit_message('00000000-0000-0000-0000-000000000400', 'ip-p', 12, 6, 20, 50, 0)$$,
  'P0001', 'invalid limit parameters', 'a zero in-flight lock is rejected'
);
select is((select count(*) from public.chat_sessions where ip_hash = 'ip-p'), 0::bigint, 'rejected parameters create nothing');

-- ---------------------------------------------------------------- history
-- Rows u1 a1 u2 a2 inserted in ONE statement, so created_at is identical: order is by id.
insert into public.chat_sessions (id, ip_hash) values (pg_temp.sid(500), 'ip-h'), (pg_temp.sid(501), 'ip-h');
insert into public.chat_messages (session_id, role, content, corpus_version_id) values
  (pg_temp.sid(500), 'user',      '"q1"',                                   '00000000-0000-0000-0000-0000000000a1'),
  (pg_temp.sid(500), 'assistant', '[{"type": "text", "text": "a1"}]',        '00000000-0000-0000-0000-0000000000a1'),
  (pg_temp.sid(500), 'user',      '"q2"',                                   '00000000-0000-0000-0000-0000000000a1'),
  (pg_temp.sid(500), 'assistant', '[{"type": "text", "text": "a2"}]',        '00000000-0000-0000-0000-0000000000a1'),
  (pg_temp.sid(501), 'user',      '"other session"',                        '00000000-0000-0000-0000-0000000000a1');
select is(
  public.begin_turn(pg_temp.sid(500), 'ip-h', 12, 6, 20, 50, 120, 24)->'history',
  '[{"role": "user", "content": "q1"},
    {"role": "assistant", "content": [{"type": "text", "text": "a1"}]},
    {"role": "user", "content": "q2"},
    {"role": "assistant", "content": [{"type": "text", "text": "a2"}]}]'::jsonb,
  'history is oldest first, content kept as stored, and only from this session'
);
do $$ begin perform public.finish_message(pg_temp.sid(500)); end $$;
select is(
  public.begin_turn(pg_temp.sid(500), 'ip-h', 12, 6, 20, 50, 120, 2)->'history',
  '[{"role": "user", "content": "q2"},
    {"role": "assistant", "content": [{"type": "text", "text": "a2"}]}]'::jsonb,
  'p_history_limit keeps the most recent messages, still oldest first'
);
do $$ begin perform public.finish_message(pg_temp.sid(500)); end $$;
select is(
  public.begin_turn(pg_temp.sid(500), 'ip-h', 12, 6, 20, 50, 120, 1)->'history',
  '[{"role": "assistant", "content": [{"type": "text", "text": "a2"}]}]'::jsonb,
  'a limit of one returns the single most recent message'
);
do $$ begin perform public.finish_message(pg_temp.sid(500)); end $$;

-- An interrupted turn (complete = false) is never replayed to the model as if it were an answer,
-- and its question goes with it, so history keeps alternating user / assistant.
insert into public.chat_messages (session_id, role, content, complete) values
  (pg_temp.sid(500), 'user',      '"q3"',                                         true),
  (pg_temp.sid(500), 'assistant', '[{"type": "text", "text": "half an ans"}]',    false);
select is(
  jsonb_array_length(public.begin_turn(pg_temp.sid(500), 'ip-h', 12, 6, 20, 50, 120, 24)->'history'), 4,
  'an incomplete assistant message and its question are left out of history'
);
do $$ begin perform public.finish_message(pg_temp.sid(500)); end $$;
insert into public.chat_messages (session_id, role, content, complete) values
  (pg_temp.sid(500), 'user',      '"q3 again"',                      true),
  (pg_temp.sid(500), 'assistant', '[{"type": "text", "text": "a3"}]', true);
select is(
  (select array_agg(h->>'role' order by o) from jsonb_array_elements(
      public.begin_turn(pg_temp.sid(500), 'ip-h', 12, 6, 20, 50, 120, 24)->'history') with ordinality as t(h, o)),
  array['user', 'assistant', 'user', 'assistant', 'user', 'assistant'],
  'after a retry the history is the complete turns only, alternating'
);
do $$ begin perform public.finish_message(pg_temp.sid(500)); end $$;
select is(
  public.begin_turn(pg_temp.sid(500), 'ip-h', 12, 6, 20, 50, 120, 3)->'history'->0,
  '{"role": "assistant", "content": [{"type": "text", "text": "a2"}]}'::jsonb,
  'the limit applies after incomplete turns are removed'
);
do $$ begin perform public.finish_message(pg_temp.sid(500)); end $$;

-- ----------------------------------------------------------- log_unanswered
select is(
  (select count(*) from generate_series(1, 3) g
    where public.log_unanswered(pg_temp.sid(3), 'question ' || g, '00000000-0000-0000-0000-0000000000a1', 3)),
  3::bigint,
  'three distinct questions in a session are logged'
);
select is(
  public.log_unanswered(pg_temp.sid(3), 'question 4', '00000000-0000-0000-0000-0000000000a1', 3),
  false,
  'the 4th logged question in a session returns false'
);
select is((select count(*) from public.unanswered_questions where session_id = pg_temp.sid(3)), 3::bigint, 'and inserts nothing');
select is(
  (select array_agg(distinct corpus_version_id) from public.unanswered_questions where session_id = pg_temp.sid(3)),
  array['00000000-0000-0000-0000-0000000000a1'::uuid],
  'the corpus version that answered is recorded'
);
select is(
  (select array_agg(distinct status) from public.unanswered_questions where session_id = pg_temp.sid(3)),
  array['new'],
  'new rows have status new'
);
select is(
  public.log_unanswered(pg_temp.sid(5), 'question 1', '00000000-0000-0000-0000-0000000000a1', 3),
  false,
  'a duplicate of a new question (from another session) returns false'
);
select is((select count(*) from public.unanswered_questions where question = 'question 1'), 1::bigint, 'and inserts nothing');
update public.unanswered_questions set status = 'answered' where question = 'question 1';
select is(
  public.log_unanswered(pg_temp.sid(5), 'question 1', '00000000-0000-0000-0000-0000000000a1', 3),
  true,
  'once the earlier row is answered the same question can be logged again'
);
-- The cap counts rows of every status.
update public.unanswered_questions set status = 'ignored' where session_id = pg_temp.sid(3);
select is(
  public.log_unanswered(pg_temp.sid(3), 'question 5', '00000000-0000-0000-0000-0000000000a1', 3),
  false,
  'ignored rows still count toward the per-session cap'
);
select is(
  public.log_unanswered(pg_temp.sid(9999), 'question for no session', '00000000-0000-0000-0000-0000000000a1', 3),
  false,
  'an unknown session logs nothing'
);
select throws_ok(
  $$select public.log_unanswered('00000000-0000-0000-0000-000000000003', 'q', null, null)$$,
  'P0001', 'invalid limit parameters', 'a null cap is rejected'
);

-- ------------------------------------------------------------------- purge
delete from public.rate_counters;
delete from public.chat_sessions;
delete from public.unanswered_questions;
insert into public.chat_sessions (id, ip_hash, created_at) values
  (pg_temp.sid(600), 'ip-pu', now() - interval '8 days'),
  (pg_temp.sid(601), 'ip-pu', now() - interval '6 days'),
  (pg_temp.sid(602), 'ip-pu', now() - interval '7 days');
insert into public.chat_messages (session_id, role, content) values
  (pg_temp.sid(600), 'user', '"old"'), (pg_temp.sid(600), 'assistant', '[]'),
  (pg_temp.sid(601), 'user', '"recent"'), (pg_temp.sid(602), 'user', '"edge"');
insert into public.unanswered_questions (session_id, question) values (pg_temp.sid(600), 'asked in an old session');
insert into public.rate_counters (ip_hash, bucket, window_start, count) values
  ('ip-pu', 'hour', pg_temp.utc_hour() - interval '2 hours', 5),  -- stale
  ('ip-pu', 'hour', pg_temp.utc_hour(),                        1),  -- current
  ('ip-pu', 'day',  pg_temp.utc_day() - interval '1 day',       9),  -- stale
  ('ip-pu', 'day',  pg_temp.utc_day(),                          1);  -- current
select is(public.purge_old_chats(7), 5, 'purge returns the rows it deleted (1 session + its 2 messages + 2 stale counters)');
select is(
  (select array_agg(id order by id) from public.chat_sessions),
  array[pg_temp.sid(601), pg_temp.sid(602)],
  'purge removes the 8-day-old session and keeps the 6-day-old one (and one at exactly 7 days)'
);
select is(
  (select array_agg(content order by id) from public.chat_messages),
  array['"recent"'::jsonb, '"edge"'::jsonb],
  'the old session''s messages went with it'
);
select is(
  (select array_agg(bucket || ':' || count order by bucket) from public.rate_counters),
  array['day:1', 'hour:1'],
  'purge removes stale rate counters and keeps the current windows'
);
select is(
  (select session_id from public.unanswered_questions where question = 'asked in an old session'),
  null,
  'an unanswered question outlives its session, unlinked from it'
);
select is(public.purge_old_chats(7), 0, 'a second purge deletes nothing');
select throws_ok($$select public.purge_old_chats(0)$$, 'P0001', 'invalid retention days', 'a retention below one day is rejected');
select throws_ok($$select public.purge_old_chats(null)$$, 'P0001', 'invalid retention days', 'a null retention is rejected');

-- ------------------------------------------------------------- roles
select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('admit_message', 'begin_turn', 'finish_message', 'log_unanswered', 'purge_old_chats')
      and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)),
  0::bigint,
  'no function is executable by PUBLIC'
);
select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('admit_message', 'begin_turn', 'finish_message', 'log_unanswered', 'purge_old_chats')
      and (p.proconfig is null or not p.proconfig @> array['search_path=""'])),
  0::bigint,
  'every function pins search_path to the empty path'
);
select ok(
  not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('begin_turn', 'finish_message', 'log_unanswered', 'purge_old_chats')
       and not p.prosecdef),
  'the four service_role entry points are security definer'
);
select ok(
  has_function_privilege('service_role', 'public.begin_turn(uuid, text, int, int, int, int, int, int)', 'execute')
  and has_function_privilege('service_role', 'public.finish_message(uuid)', 'execute')
  and has_function_privilege('service_role', 'public.log_unanswered(uuid, text, uuid, int)', 'execute')
  and has_function_privilege('service_role', 'public.purge_old_chats(int)', 'execute'),
  'service_role can execute begin_turn, finish_message, log_unanswered and purge_old_chats'
);
select ok(
  not has_function_privilege('service_role', 'public.admit_message(uuid, text, int, int, int, int, int)', 'execute'),
  'admit_message is an internal helper: service_role cannot call it'
);
select table_privs_are('public', 'chat_sessions', 'service_role', array[]::text[], 'service_role has no direct privilege on chat_sessions');
select table_privs_are('public', 'rate_counters', 'service_role', array[]::text[], 'service_role has no direct privilege on rate_counters');
select table_privs_are('public', 'unanswered_questions', 'service_role', array[]::text[], 'service_role has no direct privilege on unanswered_questions');
select table_privs_are('public', 'chat_messages', 'service_role', array['INSERT'], 'service_role may only insert chat_messages');
select is(
  (select count(*) from information_schema.role_table_grants
    where table_schema = 'public'
      and table_name in ('chat_sessions', 'chat_messages', 'rate_counters', 'unanswered_questions')
      and grantee in ('anon', 'authenticated', 'PUBLIC')),
  0::bigint,
  'anon, authenticated and PUBLIC hold no table privileges'
);

set local role anon;
select throws_ok('select * from public.chat_sessions', '42501', null, 'anon cannot select chat_sessions');
select throws_ok('select * from public.chat_messages', '42501', null, 'anon cannot select chat_messages');
select throws_ok('select * from public.rate_counters', '42501', null, 'anon cannot select rate_counters');
select throws_ok('select * from public.unanswered_questions', '42501', null, 'anon cannot select unanswered_questions');
select throws_ok(
  $$select public.begin_turn('00000000-0000-0000-0000-000000000700', 'x', 12, 6, 20, 50, 120, 24)$$,
  '42501', null, 'anon cannot call begin_turn');
select throws_ok(
  $$select public.admit_message('00000000-0000-0000-0000-000000000700', 'x', 12, 6, 20, 50, 120)$$,
  '42501', null, 'anon cannot call admit_message');
select throws_ok($$select public.finish_message('00000000-0000-0000-0000-000000000700')$$, '42501', null, 'anon cannot call finish_message');
select throws_ok(
  $$select public.log_unanswered('00000000-0000-0000-0000-000000000700', 'q', null, 3)$$,
  '42501', null, 'anon cannot call log_unanswered');
select throws_ok($$select public.purge_old_chats(7)$$, '42501', null, 'anon cannot call purge_old_chats');
reset role;

set local role authenticated;
select throws_ok('select * from public.chat_sessions', '42501', null, 'authenticated cannot select chat_sessions');
select throws_ok('select * from public.chat_messages', '42501', null, 'authenticated cannot select chat_messages');
select throws_ok('select * from public.rate_counters', '42501', null, 'authenticated cannot select rate_counters');
select throws_ok('select * from public.unanswered_questions', '42501', null, 'authenticated cannot select unanswered_questions');
select throws_ok(
  $$select public.begin_turn('00000000-0000-0000-0000-000000000700', 'x', 12, 6, 20, 50, 120, 24)$$,
  '42501', null, 'authenticated cannot call begin_turn');
select throws_ok(
  $$select public.admit_message('00000000-0000-0000-0000-000000000700', 'x', 12, 6, 20, 50, 120)$$,
  '42501', null, 'authenticated cannot call admit_message');
select throws_ok($$select public.finish_message('00000000-0000-0000-0000-000000000700')$$, '42501', null, 'authenticated cannot call finish_message');
select throws_ok(
  $$select public.log_unanswered('00000000-0000-0000-0000-000000000700', 'q', null, 3)$$,
  '42501', null, 'authenticated cannot call log_unanswered');
select throws_ok($$select public.purge_old_chats(7)$$, '42501', null, 'authenticated cannot call purge_old_chats');
reset role;

-- service_role: the Edge Function's view. begin_turn works; saving messages is a plain insert.
set local role service_role;
select is(
  public.begin_turn(pg_temp.sid(800), 'ip-svc', 12, 6, 20, 50, 120, 24)->>'allowed', 'true',
  'service_role can call begin_turn'
);
select lives_ok(
  $$insert into public.chat_messages (session_id, role, content, corpus_version_id, complete)
      values ('00000000-0000-0000-0000-000000000800', 'user', '"hello"', '00000000-0000-0000-0000-0000000000a1', true),
             ('00000000-0000-0000-0000-000000000800', 'assistant', '[]', '00000000-0000-0000-0000-0000000000a1', false)$$,
  'service_role can save both turns of a message in one insert'
);
select throws_ok('select * from public.chat_sessions', '42501', null, 'service_role cannot select chat_sessions directly');
select throws_ok('select * from public.chat_messages', '42501', null, 'service_role cannot read chat_messages (history only through begin_turn)');
select throws_ok('update public.chat_messages set complete = true', '42501', null, 'service_role cannot update chat_messages');
select throws_ok('delete from public.chat_messages', '42501', null, 'service_role cannot delete chat_messages');
select throws_ok('truncate public.chat_messages', '42501', null, 'service_role cannot truncate chat_messages');
select throws_ok(
  $$select public.admit_message('00000000-0000-0000-0000-000000000700', 'x', 12, 6, 20, 50, 120)$$,
  '42501', null, 'service_role cannot call admit_message');
reset role;

select * from finish();
rollback;
