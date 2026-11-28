-- The review loop: what is saved about a question the documents may not answer, and how the owner reads and closes it.
-- The numbers are LIMITS: unansweredPerSession 3, questionRetentionDays 90.
begin;
set local client_min_messages = warning;
create extension if not exists pgtap with schema extensions;
set local client_min_messages = notice;
select plan(30);

create function pg_temp.sid(n int) returns uuid language sql immutable as
  $$ select ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.rec(n int, q text, src text, prev text default null, reply text default 'a reply') returns boolean language sql as
  $$ select public.record_question(pg_temp.sid(n), q, null, 3, src, prev, reply) $$;

insert into public.chat_sessions (id, ip_hash) select pg_temp.sid(g), 'hash-' || g from generate_series(1, 9) g;

select ok(pg_temp.rec(1, 'What notice period?', 'not_in_corpus', 'Where does Alex work?', 'I do not have that.'), 'a question is recorded');
select results_eq(
  $$ select source, previous_question, reply, times, status from public.unanswered_questions where question = 'What notice period?' $$,
  $$ values ('not_in_corpus', 'Where does Alex work?', 'I do not have that.', 1, 'new') $$,
  'with its source, the question before it, the reply, and a count of one');

select ok(pg_temp.rec(2, 'What notice period?', 'no_sources', null, 'a newer reply'), 'asking it again counts it');
select results_eq(
  $$ select count(*)::int, max(times), max(source), max(reply), max(previous_question) from public.unanswered_questions where question = 'What notice period?' $$,
  $$ values (1, 2, 'not_in_corpus', 'a newer reply', null::text) $$,
  'in one row: the count rises, the surer source stays, the context is the newest');

select ok(pg_temp.rec(3, 'Good fit to lead?', 'no_sources'), 'an uncited reply is recorded');
select ok(pg_temp.rec(4, 'Good fit to lead?', 'judgement'), 'asked again, judged this time');
select is((select source from public.unanswered_questions where question = 'Good fit to lead?'), 'judgement', 'a judgement outranks a reply without sources');

-- the cap is per kind, so greetings cannot use up the room of a real gap
select ok(pg_temp.rec(5, 'hi', 'no_sources') and pg_temp.rec(5, 'hello', 'no_sources') and pg_temp.rec(5, 'yo', 'judgement'), 'three of the unsure kinds fit');
select ok(not pg_temp.rec(5, 'hey', 'no_sources'), 'a fourth of them does not');
select ok(pg_temp.rec(5, 'q-a', 'not_in_corpus') and pg_temp.rec(5, 'q-b', 'not_in_corpus') and pg_temp.rec(5, 'q-c', 'not_in_corpus'), 'three sure gaps still fit in the same session');
select ok(not pg_temp.rec(5, 'q-d', 'not_in_corpus'), 'a fourth sure gap does not');

select ok(not public.record_question(pg_temp.sid(999), 'q', null, 3, 'not_in_corpus', null, 'r'), 'an unknown session records nothing');
select throws_ok($$ select pg_temp.rec(6, 'q', 'greeting') $$, '23514', null, 'an unknown source is refused');
select throws_ok($$ select public.record_question(pg_temp.sid(6), 'q', null, null, 'not_in_corpus', null, 'r') $$, 'P0001', 'invalid limit parameters', 'a missing limit is refused');

-- the earlier function, which a chat function deployed before this change still calls
select ok(public.log_unanswered(pg_temp.sid(7), 'old caller', null, 3), 'log_unanswered still records');
select results_eq($$ select source, times from public.unanswered_questions where question = 'old caller' $$, $$ values ('not_in_corpus', 1) $$, 'with the defaults');

select results_eq(
  $$ select question from public.list_open_questions(2) order by question collate "C" $$,
  $$ values ('Good fit to lead?'), ('What notice period?') $$,
  'the list starts with what was asked most often');
select is((select count(*)::int from public.list_open_questions(2)), 2, 'and stops at the limit');
select is(public.count_open_questions(), (select count(*)::int from public.unanswered_questions where status = 'new'), 'the count is of the new ones');

select is(public.set_question_status(array(select id from public.unanswered_questions where question in ('hi', 'hello')), 'ignored'), 2, 'marking returns how many changed');
select is(public.set_question_status(array(select id from public.unanswered_questions where question = 'hi'), 'answered'), 0, 'only a new one can be marked');
select is((select count(*)::int from public.list_open_questions(50) where question in ('hi', 'hello')), 0, 'marked ones leave the list');
select throws_ok($$ select public.set_question_status(array[1]::bigint[], 'new') $$, 'P0001', 'invalid status', 'nothing is set back to new');

update public.unanswered_questions set created_at = now() - interval '91 days' where question in ('hi', 'old caller');
update public.unanswered_questions set created_at = now() - interval '89 days' where question = 'q-a';
select is(public.purge_old_questions(90), 2, 'saved questions older than 90 days go, reviewed or not');
select ok(exists (select 1 from public.unanswered_questions where question = 'q-a'), 'a newer one stays');
select throws_ok($$ select public.purge_old_questions(0) $$, 'P0001', 'invalid retention days', 'a retention below one day is rejected');
select throws_ok($$ select public.purge_old_questions(null) $$, 'P0001', 'invalid retention days', 'a null retention is rejected');

select ok(
  (select bool_and(has_function_privilege('service_role', f, 'execute') and not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'))
     from unnest(array['public.record_question(uuid, text, uuid, int, text, text, text)', 'public.list_open_questions(int)', 'public.count_open_questions()', 'public.set_question_status(bigint[], text)', 'public.purge_old_questions(int)']) f),
  'only the service key may call the new functions');
select table_privs_are('public', 'unanswered_questions', 'service_role', array[]::text[], 'and the table itself stays closed to it');

set local role anon;
select throws_ok('select * from public.list_open_questions(1)', '42501', null, 'anon cannot read the questions');
reset role;

select * from finish();
rollback;
