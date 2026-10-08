-- Monthly spend ledger with atomic reservation (spec D18), stale reservations (D32), and the one
-- RPC the daily cron calls (daily_maintenance).
--
-- The cap ($10, LIMITS.spendCapUsd) arrives as a parameter of reserve_spend; nothing here defaults to it.
--
-- Access model: RLS is enabled with NO policies on spend_entries and no role has any privilege on
-- it (not even service_role). The Edge Function (service_role) reaches the ledger only through the
-- security definer functions below, so a leaked service key cannot rewrite or delete spend history.
--
-- Money is `numeric`, never float: sums and comparisons are exact (0.1 + 0.2 = 0.3). Amounts are
-- rounded UP to the column's 6 decimals (micro-dollars) before they are compared or stored, so an
-- amount is never rounded below what was asked for.

-- ------------------------------------------------------------------- table
-- One row per model call. A request first RESERVES its worst-case cost, then SETTLES at the real cost
-- (or RELEASES the reservation when the call produced nothing). `month` is the first day of the UTC
-- month in which the reservation was made and never changes: a reservation made on the last day of
-- a month and settled in the next one stays in the month it was made in.
--   reserved : counts reserved_usd (actual_usd is null)
--   settled  : counts actual_usd   (reserved_usd is kept as history)
--   released : counts 0            (actual_usd stays null)
create table public.spend_entries (
  id           uuid primary key default gen_random_uuid(),
  month        date not null,
  reserved_usd numeric(10, 6) not null check (reserved_usd >= 0),
  actual_usd   numeric(10, 6) check (actual_usd >= 0),
  status       text not null default 'reserved' check (status in ('reserved', 'settled', 'released')),
  created_at   timestamptz not null default now(),
  check ((status = 'settled') = (actual_usd is not null))
);

create index spend_entries_month_status_idx on public.spend_entries (month, status);

alter table public.spend_entries enable row level security;

-- Supabase still hands TRUNCATE / REFERENCES / TRIGGER / MAINTAIN to every role on new tables:
-- take it all back. Nothing is granted back: every access is through the functions.
revoke all on table public.spend_entries from public, anon, authenticated, service_role;

-- ------------------------------------------------------------- reserve_spend
-- Reserves p_amount against the cap of the current UTC month. Returns the entry id, or null when
-- sum(settled actual) + sum(reserved) + p_amount > p_cap (a reservation exactly at the cap succeeds).
--
-- CONCURRENCY. The month's advisory lock is taken first and held to the end of the transaction, and
-- the sum and the insert both happen under it. Two concurrent reservations therefore run one after
-- the other: the second one's sum (a new statement under READ COMMITTED, the PostgREST default)
-- sees the first one's committed row, so they cannot both fit under the cap. Without the lock both
-- would read the same total and both insert. The lock is per month, so it never blocks other work;
-- settle_spend takes the same lock so a settlement is never half-visible to a reservation.
-- The key is the two-integer form: (18018, UTC month number), a separate keyspace from the
-- single-bigint keys other code may use.
--
-- FAIL CLOSED. A null / negative / NaN / infinite amount or a null / non-positive / NaN / infinite
-- cap raises and reserves nothing. NaN matters: Postgres sorts NaN above every number, so
-- `total > NaN` is never true and a NaN cap would admit everything.
create function public.reserve_spend(p_amount numeric, p_cap numeric)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_month  date := date_trunc('month', now() at time zone 'utc')::date;
  v_amount numeric;
  v_total  numeric;
  v_id     uuid;
begin
  -- `not (x >= 0 and x < Infinity)` is false only for a finite x >= 0 (NaN fails the second test, null the first).
  if p_amount is null or not (p_amount >= 0 and p_amount < 'Infinity'::numeric)
     or p_cap is null or not (p_cap > 0 and p_cap < 'Infinity'::numeric) then
    raise exception 'invalid spend parameters';
  end if;
  v_amount := ceil(p_amount * 1000000) / 1000000;

  perform pg_advisory_xact_lock(
    18018, extract(year from v_month)::int * 12 + extract(month from v_month)::int);

  select coalesce(sum(case status when 'settled' then actual_usd else reserved_usd end), 0)
    into v_total
    from public.spend_entries
   where month = v_month and status in ('reserved', 'settled');

  if v_total + v_amount > p_cap then
    return null;
  end if;

  insert into public.spend_entries (month, reserved_usd) values (v_month, v_amount)
    returning id into v_id;
  return v_id;
end;
$$;

-- -------------------------------------------------------------- settle_spend
-- Reconciles a reservation with the real cost. Only a `reserved` entry changes; the actual amount is
-- recorded as given (rounded up to 6 decimals), even above the reservation (an under-estimate must
-- show up in the month's total, never be capped down).
--
-- IDEMPOTENT. An entry that is already settled or released is left alone and the call returns
-- normally: a retry, or a request that finishes after the stale sweep settled it at its reserved
-- amount, must not double count, overwrite, or resurrect a released entry. (After a sweep the
-- reserved amount stands, so an actual that was higher than the reservation is not recorded:
-- the sweep only happens to reservations open for 10+ minutes, far beyond the 90 s maximum turn.
-- This residual under-count is accepted: it is bounded by the Anthropic Console spend limit, the
-- backstop above the app cap in D18.)
-- An UNKNOWN id raises: that is a bug (nothing deletes ledger rows), and silently ignoring it
-- would lose a real cost. The Edge Function logs the error and keeps the answer (D32).
create function public.settle_spend(p_id uuid, p_actual numeric)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_month  date;
  v_actual numeric;
begin
  if p_actual is null or not (p_actual >= 0 and p_actual < 'Infinity'::numeric) then
    raise exception 'invalid spend parameters';
  end if;
  v_actual := ceil(p_actual * 1000000) / 1000000;

  select month into v_month from public.spend_entries where id = p_id;
  if not found then
    raise exception 'spend entry % not found', p_id;
  end if;

  -- Same lock as reserve_spend: after this commits, every later reservation sees the settled amount.
  perform pg_advisory_xact_lock(
    18018, extract(year from v_month)::int * 12 + extract(month from v_month)::int);

  update public.spend_entries
     set status = 'settled', actual_usd = v_actual
   where id = p_id and status = 'reserved';
end;
$$;

-- ------------------------------------------------------------- release_spend
-- Gives a reservation back (the model call failed before costing anything). Idempotent like
-- settle_spend: only a `reserved` entry changes; settled / released entries are left alone, an
-- unknown id raises. No lock needed: lowering the total can only make a concurrent reservation
-- refuse a little early, never admit too much.
create function public.release_spend(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.spend_entries where id = p_id;
  if not found then
    raise exception 'spend entry % not found', p_id;
  end if;

  update public.spend_entries set status = 'released' where id = p_id and status = 'reserved';
end;
$$;

-- --------------------------------------------------------------- month_spend
-- Settled actual + still-reserved amounts of the current UTC month; released entries count 0.
create function public.month_spend()
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(case status when 'settled' then actual_usd else reserved_usd end), 0)
    from public.spend_entries
   where month = date_trunc('month', now() at time zone 'utc')::date
     and status in ('reserved', 'settled');
$$;

-- ------------------------------------------------- settle_stale_reservations
-- D32: a reservation still open after p_older_than (a crashed request) is settled at its reserved
-- amount: money-safe, the month's total does not change and nothing is ever under-counted. Strictly
-- older: a reservation exactly p_older_than old is left alone. Reservations of earlier months are
-- settled too (otherwise they would stay open forever). Returns how many were settled.
-- A null / non-positive interval raises: zero would settle live requests.
create function public.settle_stale_reservations(p_older_than interval default '10 minutes')
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n int;
begin
  if p_older_than is null or p_older_than <= interval '0' then
    raise exception 'invalid stale interval';
  end if;

  update public.spend_entries
     set status = 'settled', actual_usd = reserved_usd
   where status = 'reserved' and created_at < now() - p_older_than;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- ----------------------------------------------------------- daily_maintenance
-- The one RPC of the daily cron (Task 10.3). It lives here because it needs 0002 (purge_old_chats)
-- and this file (settle_stale_reservations). Returns
--   { active_version: <uuid of the active corpus version, or null>, purged: <rows purged>, stale_settled: <count> }.
-- The active-version read doubles as the keep-alive query that stops the free-tier project from
-- pausing. It reads corpus_versions directly (decision log, Task 2.3): the active_corpus view does
-- not exist until migration 0004. Parameters are validated before any work; the whole call is one
-- transaction, so a failure in any step undoes the others.
create function public.daily_maintenance(p_retention_days int, p_stale_minutes int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_active uuid;
  v_purged int;
  v_stale  int;
begin
  if p_stale_minutes is null or p_stale_minutes < 1 then
    raise exception 'invalid stale minutes';
  end if;

  select id into v_active from public.corpus_versions where status = 'active';
  v_purged := public.purge_old_chats(p_retention_days);
  v_stale  := public.settle_stale_reservations(make_interval(mins => p_stale_minutes));

  return jsonb_build_object('active_version', v_active, 'purged', v_purged, 'stale_settled', v_stale);
end;
$$;

-- ------------------------------------------------------- function privileges
revoke all on function
  public.reserve_spend(numeric, numeric),
  public.settle_spend(uuid, numeric),
  public.release_spend(uuid),
  public.month_spend(),
  public.settle_stale_reservations(interval),
  public.daily_maintenance(int, int)
  from public, anon, authenticated, service_role;

grant execute on function
  public.reserve_spend(numeric, numeric),
  public.settle_spend(uuid, numeric),
  public.release_spend(uuid),
  public.month_spend(),
  public.settle_stale_reservations(interval),
  public.daily_maintenance(int, int)
  to service_role;
