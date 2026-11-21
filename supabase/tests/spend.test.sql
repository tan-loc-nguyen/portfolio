-- Task 2.3 (D18, D32): monthly spend ledger with atomic reservation, stale reservations, daily maintenance.
--
-- The cap is LIMITS.spendCapUsd = 10 (packages/shared/src/limits.ts), passed as a parameter by the
-- Edge Function; the tests use 10 where a "real" cap is meant and other numbers where a boundary is
-- easier to read.
--
-- CONCURRENCY. pgTAP runs in one session, so it cannot race two reservations. What it can prove is
-- the sequential contract that the lock protects: the total is re-read on every call, so once the
-- cap is reached nothing more is reserved, to the micro-dollar. The race itself (40 parallel calls
-- over HTTP, exactly floor(cap / amount) of them succeed) is covered by the repeatable script
-- supabase/tests/concurrency/spend-race.sh (`pnpm db:test:concurrency`).
--
-- Time: the whole file runs in one transaction, so now() is fixed. "Last month" and "11 minutes ago"
-- are therefore seeded rows (as the table owner), not waited for. Entries are cleared between
-- sections so every section starts from an empty ledger.
begin;
set local client_min_messages = warning; -- quiet "extension already exists" notice
create extension if not exists pgtap with schema extensions;
set local client_min_messages = notice;
select plan(182);

-- Not UTC on purpose: the month must come from UTC date_trunc, not the session time zone.
set local timezone = 'Pacific/Kiritimati';

-- First day of the current UTC month, computed without date_trunc's zone argument.
create function pg_temp.utc_month() returns date language sql as
  $$ select date_trunc('month', now() at time zone 'UTC')::date $$;
create function pg_temp.last_month() returns date language sql as
  $$ select (pg_temp.utc_month() - interval '1 month')::date $$;

-- ---------------------------------------------------------------- structure
select has_table('public', 'spend_entries', 'spend_entries exists');
select col_is_pk('public', 'spend_entries', 'id', 'spend_entries is keyed by id');
select col_type_is('public', 'spend_entries', 'id', 'uuid', 'id is uuid');
select col_type_is('public', 'spend_entries', 'month', 'date', 'month is date');
select col_type_is('public', 'spend_entries', 'reserved_usd', 'numeric(10,6)', 'reserved_usd is numeric(10,6), not float');
select col_type_is('public', 'spend_entries', 'actual_usd', 'numeric(10,6)', 'actual_usd is numeric(10,6), not float');
select col_type_is('public', 'spend_entries', 'status', 'text', 'status is text');
select col_type_is('public', 'spend_entries', 'created_at', 'timestamp with time zone', 'created_at is timestamptz');
select col_not_null('public', 'spend_entries', 'month', 'month is NOT NULL');
select col_not_null('public', 'spend_entries', 'reserved_usd', 'reserved_usd is NOT NULL');
select col_not_null('public', 'spend_entries', 'status', 'status is NOT NULL');
select col_is_null('public', 'spend_entries', 'actual_usd', 'actual_usd is nullable (null until settled)');
select has_index('public', 'spend_entries', 'spend_entries_month_status_idx', array['month', 'status'], 'index spend_entries(month, status)');
select is(
  (select relrowsecurity from pg_class where oid = 'public.spend_entries'::regclass),
  true, 'RLS is enabled on spend_entries'
);
select is(
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'spend_entries'),
  0::bigint, 'spend_entries has no policies'
);
select has_function('public', 'reserve_spend', array['numeric', 'numeric'], 'reserve_spend(numeric, numeric)');
select has_function('public', 'settle_spend', array['uuid', 'numeric'], 'settle_spend(uuid, numeric)');
select has_function('public', 'release_spend', array['uuid'], 'release_spend(uuid)');
select has_function('public', 'month_spend', array[]::text[], 'month_spend()');
select has_function('public', 'settle_stale_reservations', array['interval'], 'settle_stale_reservations(interval)');
select has_function('public', 'daily_maintenance', array['integer', 'integer'], 'daily_maintenance(int, int)');
select function_returns('public', 'reserve_spend', array['numeric', 'numeric'], 'uuid', 'reserve_spend returns uuid');
select function_returns('public', 'settle_spend', array['uuid', 'numeric'], 'void', 'settle_spend returns void');
select function_returns('public', 'release_spend', array['uuid'], 'void', 'release_spend returns void');
select function_returns('public', 'month_spend', array[]::text[], 'numeric', 'month_spend returns numeric');
select function_returns('public', 'settle_stale_reservations', array['interval'], 'integer', 'settle_stale_reservations returns int');
select function_returns('public', 'daily_maintenance', array['integer', 'integer'], 'jsonb', 'daily_maintenance returns jsonb');

-- Table constraints: status values, and a settled entry has an actual amount (others do not).
select throws_ok(
  $$insert into public.spend_entries (month, reserved_usd, status) values (date '2026-01-01', 1, 'bogus')$$,
  '23514', null, 'status must be reserved, settled or released');
select throws_ok(
  $$insert into public.spend_entries (month, reserved_usd, status) values (date '2026-01-01', 1, 'settled')$$,
  '23514', null, 'a settled entry must have an actual amount');
select throws_ok(
  $$insert into public.spend_entries (month, reserved_usd, actual_usd, status) values (date '2026-01-01', 1, 1, 'reserved')$$,
  '23514', null, 'a reserved entry has no actual amount yet');
select throws_ok(
  $$insert into public.spend_entries (month, reserved_usd, status) values (date '2026-01-01', -1, 'reserved')$$,
  '23514', null, 'reserved_usd cannot be negative');
select throws_ok(
  $$insert into public.spend_entries (month, reserved_usd, actual_usd, status) values (date '2026-01-01', 1, -1, 'settled')$$,
  '23514', null, 'actual_usd cannot be negative');

-- ------------------------------------------------------------ empty ledger
select is(public.month_spend(), 0::numeric, 'month_spend of an empty ledger is 0 (not null)');

-- ------------------------------------------------- reserve: basics and cap
select lives_ok($$select public.reserve_spend(4, 10)$$, 'reserve 4 of a 10 cap');
select is(
  (select count(*) from public.spend_entries), 1::bigint, 'one entry was written');
select is(
  (select month from public.spend_entries), pg_temp.utc_month(),
  'the entry belongs to the current UTC month (first day), not the session-zone month');
select is((select reserved_usd from public.spend_entries), 4::numeric, 'reserved_usd is the amount');
select is((select actual_usd from public.spend_entries), null, 'actual_usd is null while reserved');
select is((select status from public.spend_entries), 'reserved', 'status is reserved');
select is((select created_at from public.spend_entries), now(), 'created_at defaults to now()');
select is(public.month_spend(), 4::numeric, 'month_spend counts the reserved amount');
select isnt(public.reserve_spend(5.5, 10), null, 'reserve 5.5 more (total 9.5)');
select is(public.month_spend(), 9.5::numeric, 'month_spend is 9.5');
select isnt(public.reserve_spend(0.5, 10), null, 'a reservation exactly at the cap succeeds (total 10)');
select is(public.month_spend(), 10::numeric, 'month_spend is exactly the cap');
select is(public.reserve_spend(0.000001, 10), null, '1 micro-dollar over the cap returns null');
select is(public.reserve_spend(0.5, 10), null, 'half a dollar over the cap returns null');
select is((select count(*) from public.spend_entries), 3::bigint, 'refused reservations write nothing');
select is(public.month_spend(), 10::numeric, 'month_spend unchanged by refusals');
select is(public.reserve_spend(10.000001, 10), null, 'a reservation larger than the whole cap returns null');
select is(pg_typeof(public.reserve_spend(1, 10))::text, 'uuid', 'reserve_spend returns a uuid');
delete from public.spend_entries;

-- A lower cap than the existing total refuses everything, even a tiny amount.
insert into public.spend_entries (month, reserved_usd, actual_usd, status)
  values (pg_temp.utc_month(), 5, 12, 'settled');
select is(public.reserve_spend(0.000001, 10), null, 'month already over the cap (actual > cap): nothing more is reserved');
delete from public.spend_entries;

-- The cap is a parameter: the same ledger under a bigger cap admits more.
select isnt(public.reserve_spend(9, 10), null, 'reserve 9 of 10');
select is(public.reserve_spend(2, 10), null, '2 more does not fit under 10');
select isnt(public.reserve_spend(2, 11), null, '... but fits under a cap of 11');
delete from public.spend_entries;

-- Micro-dollar precision and rounding: stored at 6 decimals, rounded UP so a reservation never under-reserves.
select isnt(public.reserve_spend(0.0000001, 10), null, 'a sub-micro-dollar reservation is accepted');
select is((select reserved_usd from public.spend_entries), 0.000001::numeric, 'and rounded up to 0.000001');
delete from public.spend_entries;
select isnt(public.reserve_spend(0, 10), null, 'a zero reservation is accepted');
select is((select reserved_usd from public.spend_entries), 0::numeric, 'and stored as 0');
delete from public.spend_entries;
-- Cap arithmetic is exact (numeric): 0.1 + 0.2 fits a cap of 0.3 (it would not with floats).
select isnt(public.reserve_spend(0.1, 0.3), null, '0.1 under a 0.3 cap');
select isnt(public.reserve_spend(0.2, 0.3), null, '0.1 + 0.2 fits exactly under 0.3 (numeric, not float)');
select is(public.reserve_spend(0.000001, 0.3), null, 'and nothing more');
delete from public.spend_entries;

-- ------------------------------------------------ reserve: argument checks
select throws_ok($$select public.reserve_spend(null, 10)$$, 'P0001', 'invalid spend parameters', 'null amount raises');
select throws_ok($$select public.reserve_spend(-1, 10)$$, 'P0001', 'invalid spend parameters', 'negative amount raises');
select throws_ok($$select public.reserve_spend(-0.000001, 10)$$, 'P0001', 'invalid spend parameters', 'a tiny negative amount raises');
select throws_ok($$select public.reserve_spend('NaN'::numeric, 10)$$, 'P0001', 'invalid spend parameters', 'NaN amount raises (NaN sorts above every number)');
select throws_ok($$select public.reserve_spend('Infinity'::numeric, 10)$$, 'P0001', 'invalid spend parameters', 'infinite amount raises');
select throws_ok($$select public.reserve_spend(1, null)$$, 'P0001', 'invalid spend parameters', 'null cap raises');
select throws_ok($$select public.reserve_spend(1, 0)$$, 'P0001', 'invalid spend parameters', 'zero cap raises');
select throws_ok($$select public.reserve_spend(1, -5)$$, 'P0001', 'invalid spend parameters', 'negative cap raises');
select throws_ok($$select public.reserve_spend(1, 'NaN'::numeric)$$, 'P0001', 'invalid spend parameters', 'NaN cap raises (would admit everything)');
select throws_ok($$select public.reserve_spend(1, 'Infinity'::numeric)$$, 'P0001', 'invalid spend parameters', 'infinite cap raises');
select throws_ok($$select public.reserve_spend(10000, 20000)$$, '22003', null, 'an amount beyond numeric(10,6) fails loudly');
select is((select count(*) from public.spend_entries), 0::bigint, 'no invalid call reserved anything');

-- ------------------------------------------------------- settle and release
do $$
declare a uuid; b uuid;
begin
  a := public.reserve_spend(4, 10);
  b := public.reserve_spend(3, 10);
  create temp table ids (name text, id uuid);
  insert into ids values ('a', a), ('b', b);
end;
$$;
select is(public.month_spend(), 7::numeric, 'two reservations: 4 + 3');

-- settle replaces the reservation by the actual amount
select lives_ok(format($$select public.settle_spend(%L, 1.25)$$, (select id from ids where name = 'a')), 'settle a at 1.25');
select is((select status from public.spend_entries where id = (select id from ids where name = 'a')), 'settled', 'status is settled');
select is((select actual_usd from public.spend_entries where id = (select id from ids where name = 'a')), 1.25::numeric, 'actual_usd recorded');
select is((select reserved_usd from public.spend_entries where id = (select id from ids where name = 'a')), 4::numeric, 'reserved_usd is kept as history');
select is(public.month_spend(), 4.25::numeric, 'month_spend = actual 1.25 + reserved 3 (the 4 is replaced)');
select isnt(public.reserve_spend(5.75, 10), null, 'the freed budget can be reserved again, up to the cap');
select is(public.reserve_spend(0.000001, 10), null, '... and the cap holds');

-- release removes the reservation
select lives_ok(format($$select public.release_spend(%L)$$, (select id from ids where name = 'b')), 'release b');
select is((select status from public.spend_entries where id = (select id from ids where name = 'b')), 'released', 'status is released');
select is((select actual_usd from public.spend_entries where id = (select id from ids where name = 'b')), null, 'a released entry has no actual');
select is(public.month_spend(), 7::numeric, 'month_spend = 1.25 + 5.75 (b no longer counts)');
select isnt(public.reserve_spend(3, 10), null, 'release then re-reserve the same amount works');
select is(public.month_spend(), 10::numeric, 'back at the cap');

-- double settle / release / mixed: no-ops, never double count or resurrect
select lives_ok(format($$select public.settle_spend(%L, 9)$$, (select id from ids where name = 'a')), 'settling a settled entry does not raise');
select is((select actual_usd from public.spend_entries where id = (select id from ids where name = 'a')), 1.25::numeric, 'the first settle stands');
select lives_ok(format($$select public.release_spend(%L)$$, (select id from ids where name = 'a')), 'releasing a settled entry does not raise');
select is((select status from public.spend_entries where id = (select id from ids where name = 'a')), 'settled', 'a settled entry is not released');
select lives_ok(format($$select public.settle_spend(%L, 2)$$, (select id from ids where name = 'b')), 'settling a released entry does not raise');
select is((select status from public.spend_entries where id = (select id from ids where name = 'b')), 'released', 'a released entry is not resurrected');
select is((select actual_usd from public.spend_entries where id = (select id from ids where name = 'b')), null, '... and gets no actual');
select lives_ok(format($$select public.release_spend(%L)$$, (select id from ids where name = 'b')), 'releasing twice does not raise');
select is(public.month_spend(), 10::numeric, 'month_spend unchanged by all the repeated calls');
-- unknown ids are a bug, not an already-final entry: loud.
select throws_ok(
  $$select public.settle_spend('00000000-0000-0000-0000-00000000dead', 1)$$,
  'P0001', 'spend entry 00000000-0000-0000-0000-00000000dead not found', 'settle of an unknown id raises');
select throws_ok(
  $$select public.release_spend('00000000-0000-0000-0000-00000000dead')$$,
  'P0001', 'spend entry 00000000-0000-0000-0000-00000000dead not found', 'release of an unknown id raises');
select throws_ok($$select public.settle_spend(null, 1)$$, 'P0001', 'spend entry <NULL> not found', 'settle of a null id raises');
select throws_ok($$select public.release_spend(null)$$, 'P0001', 'spend entry <NULL> not found', 'release of a null id raises');
drop table ids;
delete from public.spend_entries;

-- settle with actual > reserved: the actual is recorded as is (never capped down)
do $$
declare a uuid;
begin
  a := public.reserve_spend(1, 10);
  perform public.settle_spend(a, 1.5);
  create temp table ids (id uuid);
  insert into ids values (a);
end;
$$;
select is((select actual_usd from public.spend_entries), 1.5::numeric, 'actual above the reservation is recorded in full');
select is((select reserved_usd from public.spend_entries), 1::numeric, 'reserved_usd unchanged');
select is(public.month_spend(), 1.5::numeric, 'and month_spend reflects the actual');
select is(public.reserve_spend(8.500001, 10), null, 'the overrun counts against the cap');
select isnt(public.reserve_spend(8.5, 10), null, '... exactly to the cap');
drop table ids;
delete from public.spend_entries;

-- settle at 0 (a request that cost nothing) frees the whole reservation but stays settled
do $$
declare a uuid;
begin
  a := public.reserve_spend(2, 10);
  perform public.settle_spend(a, 0);
end;
$$;
select is((select status || ':' || actual_usd from public.spend_entries), 'settled:0.000000', 'settle at 0 is a settled entry with actual 0');
select is(public.month_spend(), 0::numeric, 'and costs nothing');
delete from public.spend_entries;

-- the actual is rounded UP to the 6-decimal column (never under-counts)
do $$
declare a uuid;
begin
  a := public.reserve_spend(1, 10);
  perform public.settle_spend(a, 0.0123451);
end;
$$;
select is((select actual_usd from public.spend_entries), 0.012346::numeric, 'actual 0.0123451 is stored as 0.012346');
delete from public.spend_entries;

-- settle argument checks: the entry stays reserved
do $$
declare a uuid;
begin
  a := public.reserve_spend(1, 10);
  create temp table ids2 (id uuid);
  insert into ids2 values (a);
end;
$$;
select throws_ok(format($$select public.settle_spend(%L, null)$$, (select id from ids2)), 'P0001', 'invalid spend parameters', 'settle with a null actual raises');
select throws_ok(format($$select public.settle_spend(%L, -0.01)$$, (select id from ids2)), 'P0001', 'invalid spend parameters', 'settle with a negative actual raises');
select throws_ok(format($$select public.settle_spend(%L, %L::numeric)$$, (select id from ids2), 'NaN'), 'P0001', 'invalid spend parameters', 'settle with NaN raises');
select throws_ok(format($$select public.settle_spend(%L, %L::numeric)$$, (select id from ids2), 'Infinity'), 'P0001', 'invalid spend parameters', 'settle with an infinite actual raises');
select is((select status from public.spend_entries), 'reserved', 'the entry is still reserved after the rejected calls');
select is(public.month_spend(), 1::numeric, 'and still counts its reservation');
drop table ids2;
delete from public.spend_entries;

-- ------------------------------------------------------- month boundaries
insert into public.spend_entries (month, reserved_usd, actual_usd, status) values
  (pg_temp.last_month(), 9, 9, 'settled'),
  (pg_temp.last_month(), 9, null, 'reserved'),
  (pg_temp.last_month() - 40, 9, 9, 'settled');
select is(public.month_spend(), 0::numeric, 'entries of earlier months do not count');
select isnt(public.reserve_spend(10, 10), null, 'last month''s spend does not eat this month''s cap');
select is(public.month_spend(), 10::numeric, 'only this month counts');
delete from public.spend_entries;

-- Next month (cannot happen from the clock; guards the month filter in both directions).
insert into public.spend_entries (month, reserved_usd, actual_usd, status)
  values ((pg_temp.utc_month() + interval '1 month')::date, 9, 9, 'settled');
select is(public.month_spend(), 0::numeric, 'entries of a later month do not count either');
delete from public.spend_entries;

-- A reservation made on the last day of last month and settled this month stays in last month.
do $$
declare a uuid;
begin
  insert into public.spend_entries (month, reserved_usd, status, created_at)
    values (pg_temp.last_month(), 2, 'reserved', pg_temp.utc_month()::timestamptz - interval '1 minute')
    returning id into a;
  perform public.settle_spend(a, 3);
  create temp table ids (id uuid);
  insert into ids values (a);
end;
$$;
select is((select month from public.spend_entries), pg_temp.last_month(), 'settling does not move the entry to the current month');
select is((select actual_usd from public.spend_entries), 3::numeric, 'it is settled at its actual');
select is(public.month_spend(), 0::numeric, 'and it does not count towards the current month');
drop table ids;
delete from public.spend_entries;

-- ------------------------------------------------- stale reservations
insert into public.spend_entries (month, reserved_usd, actual_usd, status, created_at) values
  (pg_temp.utc_month(), 1, null, 'reserved', now() - interval '11 minutes'),
  (pg_temp.utc_month(), 2, null, 'reserved', now() - interval '5 minutes'),
  (pg_temp.utc_month(), 4, null, 'reserved', now() - interval '10 minutes'),
  (pg_temp.utc_month(), 8, null, 'reserved', now() - interval '10 minutes 1 second'),
  (pg_temp.utc_month(), 0.5, 0.25, 'settled', now() - interval '3 hours'),
  (pg_temp.utc_month(), 0.5, null, 'released', now() - interval '3 hours');
select is(public.settle_stale_reservations(), 2, 'default 10 minutes: settles 11 min and 10 min 1 s old reservations, returns 2');
select is(
  (select array_agg(reserved_usd || ':' || status || ':' || coalesce(actual_usd::text, '-') order by reserved_usd)
     from public.spend_entries where created_at > now() - interval '12 minutes'),
  array['1.000000:settled:1.000000', '2.000000:reserved:-', '4.000000:reserved:-', '8.000000:settled:8.000000'],
  'stale ones settle at their reserved amount; 5 min and exactly 10 min old (not older than) are left alone');
select is(
  (select array_agg(status || ':' || coalesce(actual_usd::text, '-') order by status)
     from public.spend_entries where created_at = now() - interval '3 hours'),
  array['released:-', 'settled:0.250000'],
  'old settled and released entries are untouched (no overwrite of an actual, no resurrection)');
select is(public.month_spend(), 15.25::numeric, 'month_spend: settled 1 + 8 + 0.25 plus reserved 2 + 4 (stale settling never changes the total)');
select is(public.settle_stale_reservations(), 0, 'a second run finds nothing');
select is(public.settle_stale_reservations('4 minutes'), 2, 'a custom interval is honoured (the 5 and 10 minute old ones)');
select is(public.settle_stale_reservations('1 hour'), 0, 'a longer interval finds nothing');
select throws_ok($$select public.settle_stale_reservations(null)$$, 'P0001', 'invalid stale interval', 'a null interval raises');
select throws_ok($$select public.settle_stale_reservations(interval '0')$$, 'P0001', 'invalid stale interval', 'a zero interval raises (it would settle live requests)');
select throws_ok($$select public.settle_stale_reservations(interval '-1 minute')$$, 'P0001', 'invalid stale interval', 'a negative interval raises');
delete from public.spend_entries;

-- Stale reservations of earlier months are settled too (they are open forever otherwise).
insert into public.spend_entries (month, reserved_usd, status, created_at)
  values (pg_temp.last_month(), 3, 'reserved', now() - interval '40 days');
select is(public.settle_stale_reservations(), 1, 'a stale reservation from last month is settled');
select is((select status || ':' || actual_usd from public.spend_entries), 'settled:3.000000', 'at its reserved amount');
select is(public.month_spend(), 0::numeric, 'and stays out of this month');
delete from public.spend_entries;

-- -------------------------------------------------------- daily_maintenance
select is(
  public.daily_maintenance(7, 10),
  '{"active_version": null, "purged": 0, "stale_settled": 0}'::jsonb,
  'daily_maintenance on an empty database: no active version, nothing purged or settled');

insert into public.corpus_versions (id, note) values ('00000000-0000-0000-0000-0000000000b1', 'active for maintenance');
do $$
begin
  insert into public.corpus_documents (version_id, slug, type, title, body)
    values ('00000000-0000-0000-0000-0000000000b1', 'profile', 'profile', 'Profile', 'body');
  perform public.record_eval_pass(
    '00000000-0000-0000-0000-0000000000b1',
    (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000b1'),
    '{}', repeat('0', 64), 'full', '{c}');
  perform public.activate_corpus_version('00000000-0000-0000-0000-0000000000b1');
end;
$$;
-- A draft next to the active version must not be reported.
insert into public.corpus_versions (id, note) values ('00000000-0000-0000-0000-0000000000b2', 'a draft');

insert into public.chat_sessions (id, ip_hash, created_at) values
  ('00000000-0000-0000-0000-0000000000c1', 'old', now() - interval '8 days'),
  ('00000000-0000-0000-0000-0000000000c2', 'new', now() - interval '1 day');
insert into public.spend_entries (month, reserved_usd, status, created_at) values
  (pg_temp.utc_month(), 1, 'reserved', now() - interval '11 minutes'),
  (pg_temp.utc_month(), 2, 'reserved', now() - interval '1 minute');

select is(
  public.daily_maintenance(7, 10),
  '{"active_version": "00000000-0000-0000-0000-0000000000b1", "purged": 1, "stale_settled": 1}'::jsonb,
  'daily_maintenance returns the active version, the purge count and the stale count');
select is((select count(*) from public.chat_sessions), 1::bigint, 'it purged the old chat session (purge_old_chats)');
select is((select count(*) from public.spend_entries where status = 'settled' and actual_usd = reserved_usd), 1::bigint, 'it settled the stale reservation at its reserved amount');
select is((select count(*) from public.spend_entries where status = 'reserved'), 1::bigint, 'the fresh reservation is untouched');
select is(
  public.daily_maintenance(7, 10),
  '{"active_version": "00000000-0000-0000-0000-0000000000b1", "purged": 0, "stale_settled": 0}'::jsonb,
  'a second run does nothing');
select is(
  (select array_agg(k order by k) from jsonb_object_keys(public.daily_maintenance(7, 10)) k),
  array['active_version', 'purged', 'stale_settled'],
  'exactly the three keys');
-- stale_minutes builds the interval: 1 minute makes the 1-minute-old reservation... not older, still alone
select is((public.daily_maintenance(7, 1)->>'stale_settled')::int, 0, 'p_stale_minutes = 1 leaves a reservation made 1 minute ago (not older than)');
update public.spend_entries set created_at = now() - interval '2 minutes' where status = 'reserved';
select is((public.daily_maintenance(7, 1)->>'stale_settled')::int, 1, 'p_stale_minutes = 1 settles one 2 minutes old');
select throws_ok($$select public.daily_maintenance(7, 0)$$, 'P0001', 'invalid stale minutes', 'p_stale_minutes = 0 raises');
select throws_ok($$select public.daily_maintenance(7, null)$$, 'P0001', 'invalid stale minutes', 'null p_stale_minutes raises');
select throws_ok($$select public.daily_maintenance(7, -5)$$, 'P0001', 'invalid stale minutes', 'negative p_stale_minutes raises');
select throws_ok($$select public.daily_maintenance(0, 10)$$, 'P0001', 'invalid retention days', 'p_retention_days = 0 raises (from purge_old_chats)');
select throws_ok($$select public.daily_maintenance(null, 10)$$, 'P0001', 'invalid retention days', 'null p_retention_days raises');
-- A failed call rolls back as a whole: no partial maintenance.
insert into public.spend_entries (month, reserved_usd, status, created_at)
  values (pg_temp.utc_month(), 5, 'reserved', now() - interval '30 minutes');
select throws_ok($$select public.daily_maintenance(0, 10)$$, 'P0001', 'invalid retention days', 'a bad retention parameter fails the call');
select is((select count(*) from public.spend_entries where status = 'reserved'), 1::bigint, '... without settling anything (parameters are validated before any work)');
delete from public.spend_entries;

-- --------------------------------------------------------------- privileges
-- Every function: definer where needed, search_path pinned, EXECUTE for service_role only (and the owner).
select is(
  (select array_agg(p.proname::text order by p.proname::text)
     from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('reserve_spend', 'settle_spend', 'release_spend', 'month_spend', 'settle_stale_reservations', 'daily_maintenance')
      and p.prosecdef and p.proconfig = array['search_path=""']),
  array['daily_maintenance', 'month_spend', 'release_spend', 'reserve_spend', 'settle_spend', 'settle_stale_reservations'],
  'all six functions are security definer with search_path pinned to empty');
select is(
  (select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
     from pg_proc p, aclexplode(p.proacl) a
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('reserve_spend', 'settle_spend', 'release_spend', 'month_spend', 'settle_stale_reservations', 'daily_maintenance')),
  array['postgres', 'service_role'],
  'EXECUTE belongs to the owner and service_role only: no PUBLIC (grantee 0), anon or authenticated');
select is(
  (select count(*) from pg_proc p, aclexplode(p.proacl) a
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('reserve_spend', 'settle_spend', 'release_spend', 'month_spend', 'settle_stale_reservations', 'daily_maintenance')
      and a.grantee = 0),
  0::bigint, 'no function is executable by PUBLIC');
select is(
  (select count(*) from pg_class c, aclexplode(c.relacl) a
    where c.oid = 'public.spend_entries'::regclass and a.grantee <> c.relowner),
  0::bigint, 'no role other than the owner has any privilege on spend_entries (incl. PUBLIC)');

insert into public.spend_entries (id, month, reserved_usd, status)
  values ('00000000-0000-0000-0000-0000000000d1', pg_temp.utc_month(), 1, 'reserved');

set local role anon;
select throws_ok('select * from public.spend_entries', '42501', null, 'anon cannot select spend_entries');
select throws_ok('insert into public.spend_entries (month, reserved_usd) values (current_date, 1)', '42501', null, 'anon cannot insert into spend_entries');
select throws_ok($$select public.reserve_spend(1, 10)$$, '42501', null, 'anon cannot call reserve_spend');
select throws_ok($$select public.settle_spend('00000000-0000-0000-0000-0000000000d1', 1)$$, '42501', null, 'anon cannot call settle_spend');
select throws_ok($$select public.release_spend('00000000-0000-0000-0000-0000000000d1')$$, '42501', null, 'anon cannot call release_spend');
select throws_ok($$select public.month_spend()$$, '42501', null, 'anon cannot call month_spend');
select throws_ok($$select public.settle_stale_reservations()$$, '42501', null, 'anon cannot call settle_stale_reservations');
select throws_ok($$select public.daily_maintenance(7, 10)$$, '42501', null, 'anon cannot call daily_maintenance');
reset role;

set local role authenticated;
select throws_ok('select * from public.spend_entries', '42501', null, 'authenticated cannot select spend_entries');
select throws_ok('insert into public.spend_entries (month, reserved_usd) values (current_date, 1)', '42501', null, 'authenticated cannot insert into spend_entries');
select throws_ok($$select public.reserve_spend(1, 10)$$, '42501', null, 'authenticated cannot call reserve_spend');
select throws_ok($$select public.settle_spend('00000000-0000-0000-0000-0000000000d1', 1)$$, '42501', null, 'authenticated cannot call settle_spend');
select throws_ok($$select public.release_spend('00000000-0000-0000-0000-0000000000d1')$$, '42501', null, 'authenticated cannot call release_spend');
select throws_ok($$select public.month_spend()$$, '42501', null, 'authenticated cannot call month_spend');
select throws_ok($$select public.settle_stale_reservations()$$, '42501', null, 'authenticated cannot call settle_stale_reservations');
select throws_ok($$select public.daily_maintenance(7, 10)$$, '42501', null, 'authenticated cannot call daily_maintenance');
reset role;

-- service_role: everything through the functions, nothing on the table.
set local role service_role;
select throws_ok('select * from public.spend_entries', '42501', null, 'service_role cannot select spend_entries');
select throws_ok('insert into public.spend_entries (month, reserved_usd) values (current_date, 1)', '42501', null, 'service_role cannot insert into spend_entries directly');
select throws_ok(q, '42501', null, 'service_role cannot ' || label)
  from (values
    ('update public.spend_entries set actual_usd = 0', 'update spend_entries'),
    ('delete from public.spend_entries', 'delete from spend_entries'),
    ('truncate public.spend_entries', 'truncate spend_entries')) as t(q, label);
select isnt(public.reserve_spend(1, 10), null, 'service_role can call reserve_spend');
select lives_ok($$select public.settle_spend('00000000-0000-0000-0000-0000000000d1', 1)$$, 'service_role can call settle_spend');
select lives_ok($$select public.release_spend('00000000-0000-0000-0000-0000000000d1')$$, 'service_role can call release_spend');
select is(public.month_spend(), 2::numeric, 'service_role can call month_spend (settled 1 + reserved 1)');
select is(public.settle_stale_reservations(), 0, 'service_role can call settle_stale_reservations');
select is(
  (public.daily_maintenance(7, 10)->>'stale_settled')::int, 0,
  'service_role can call daily_maintenance');
reset role;

select * from finish();
rollback;
