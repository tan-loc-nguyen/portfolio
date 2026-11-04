-- Monthly spend ledger with atomic reservation (D18) and stale sweep (D32).
-- RLS on, no policies, no grants: access only via the security definer functions below.
-- Amounts are numeric, rounded UP to 6 decimals.

-- ------------------------------------------------------------------- table
-- reserve worst case, then settle at real cost or release; `month` is the UTC month of the reservation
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

-- Supabase grants TRUNCATE/REFERENCES/TRIGGER/MAINTAIN by default; all access goes through functions
revoke all on table public.spend_entries from public, anon, authenticated, service_role;

-- ------------------------------------------------------------- reserve_spend
-- Returns null when over the cap; the per-month advisory lock serialises sum+insert.
-- Fails closed on null/negative/NaN/infinite args (NaN sorts above every number, so a NaN cap admits all).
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
  -- false only for finite x >= 0 (NaN fails the second test, null the first)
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
-- Idempotent: only a `reserved` entry changes; actual is kept even above the reservation.
-- Under-count after a stale sweep is accepted, bounded by the Console spend limit (D18).
-- Unknown id raises: ignoring it would lose a real cost (Edge Function logs and keeps the answer, D32).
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

  -- same lock as reserve_spend
  perform pg_advisory_xact_lock(
    18018, extract(year from v_month)::int * 12 + extract(month from v_month)::int);

  update public.spend_entries
     set status = 'settled', actual_usd = v_actual
   where id = p_id and status = 'reserved';
end;
$$;

-- ------------------------------------------------------------- release_spend
-- Idempotent like settle_spend. No lock: lowering the total can only refuse a reservation early.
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
-- Settled actual + reserved of the current UTC month; released counts 0.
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
-- D32: reservations older than p_older_than settle at their reserved amount; zero would settle live requests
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
-- Daily cron RPC; the active-version read is the free-tier keep-alive (view arrives only in 0004)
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
