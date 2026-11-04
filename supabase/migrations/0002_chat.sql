-- Chat sessions, messages, abuse limits, unanswered log, retention (D16, D17, D18, D30, D32).
-- Limits (LIMITS in packages/shared) arrive as function parameters; nothing here defaults to them.
-- RLS on, no policies; service_role only gets INSERT on chat_messages, the rest via security definer functions.

-- ------------------------------------------------------------------- tables
-- ip_hash is the salted hash, never the IP (D16, D18)
create table public.chat_sessions (
  id               uuid primary key,
  ip_hash          text not null,
  visitor_messages int not null default 0 check (visitor_messages >= 0),
  in_flight_until  timestamptz,
  created_at       timestamptz not null default now()
);

-- Server-side conversation copy (D30); complete = false marks a cut-short answer (see begin_turn)
create table public.chat_messages (
  id                bigint generated always as identity primary key,
  session_id        uuid not null references public.chat_sessions (id) on delete cascade,
  role              text not null check (role in ('user', 'assistant')),
  content           jsonb not null,
  corpus_version_id uuid references public.corpus_versions (id),
  complete          boolean not null default true,
  created_at        timestamptz not null default now()
);

-- per hashed IP and UTC window (D18)
create table public.rate_counters (
  ip_hash      text not null,
  bucket       text not null check (bucket in ('hour', 'day')),
  window_start timestamptz not null,
  count        int not null default 0 check (count >= 0),
  primary key (ip_hash, bucket, window_start)
);

-- D17; session_id is nulled on purge (D30) so the question outlives the chat
create table public.unanswered_questions (
  id                bigint generated always as identity primary key,
  session_id        uuid references public.chat_sessions (id) on delete set null,
  question          text not null,
  reason            text,
  corpus_version_id uuid references public.corpus_versions (id),
  status            text not null default 'new' check (status in ('new', 'answered', 'ignored')),
  created_at        timestamptz not null default now()
);

create index chat_messages_session_created_idx on public.chat_messages (session_id, created_at);
create index chat_sessions_created_idx on public.chat_sessions (created_at);
create index unanswered_questions_session_idx on public.unanswered_questions (session_id);
-- one open row per question; makes log_unanswered duplicate check race-free
create unique index unanswered_questions_new_question_key
  on public.unanswered_questions (question) where status = 'new';

alter table public.chat_sessions enable row level security;
alter table public.chat_messages enable row level security;
alter table public.rate_counters enable row level security;
alter table public.unanswered_questions enable row level security;

-- ---------------------------------------------------------------- privileges
-- Supabase grants TRUNCATE/REFERENCES/TRIGGER/MAINTAIN by default; revoke, then grant only what is needed
revoke all on table
  public.chat_sessions, public.chat_messages, public.rate_counters, public.unanswered_questions
  from public, anon, authenticated, service_role;

-- no select/update/delete: a leaked service key must not expose chats; reads go via begin_turn
grant insert on public.chat_messages to service_role;

-- ------------------------------------------------------------ admit_message
-- Internal helper of begin_turn (not granted). The session row lock serialises requests per session,
-- so check-and-set of in-flight is atomic; the guarded counter upsert admits exactly `limit` per IP.
-- Lock order session -> hour -> day avoids deadlocks. Session ids are bearer tokens: any ip_hash is accepted.
-- A refusal consumes nothing: the hour increment is taken back, a session created by it is removed.
create function public.admit_message(
  p_session           uuid,
  p_ip_hash           text,
  p_session_max       int,
  p_nudge_at          int,
  p_per_hour          int,
  p_per_day           int,
  p_in_flight_seconds int
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_inserted   int;
  v_session    public.chat_sessions;
  v_hour_start timestamptz := date_trunc('hour', now(), 'UTC');
  v_day_start  timestamptz := date_trunc('day', now(), 'UTC');
  v_count      int;
begin
  -- null/non-positive limit would silently disable it: fail closed
  if p_session_max is null or p_session_max < 1
     or p_nudge_at is null or p_nudge_at < 1
     or p_per_hour is null or p_per_hour < 1
     or p_per_day is null or p_per_day < 1
     or p_in_flight_seconds is null or p_in_flight_seconds < 1 then
    raise exception 'invalid limit parameters';
  end if;

  insert into public.chat_sessions (id, ip_hash) values (p_session, p_ip_hash)
    on conflict (id) do nothing;
  get diagnostics v_inserted = row_count;

  select * into v_session from public.chat_sessions where id = p_session for update;
  if not found then
    -- purged concurrently
    raise exception 'chat session % disappeared', p_session;
  end if;

  if v_session.in_flight_until > now() then
    return jsonb_build_object('allowed', false, 'notice', 'busy');
  end if;

  if v_session.visitor_messages >= p_session_max then
    return jsonb_build_object('allowed', false, 'notice', 'session_limit');
  end if;

  -- no row returned = the guard refused
  insert into public.rate_counters as c (ip_hash, bucket, window_start, count)
    values (p_ip_hash, 'hour', v_hour_start, 1)
    on conflict (ip_hash, bucket, window_start) do update set count = c.count + 1 where c.count < p_per_hour
    returning c.count into v_count;
  if not found then
    if v_inserted = 1 then
      delete from public.chat_sessions where id = p_session;
    end if;
    return jsonb_build_object('allowed', false, 'notice', 'rate_limited');
  end if;

  insert into public.rate_counters as c (ip_hash, bucket, window_start, count)
    values (p_ip_hash, 'day', v_day_start, 1)
    on conflict (ip_hash, bucket, window_start) do update set count = c.count + 1 where c.count < p_per_day
    returning c.count into v_count;
  if not found then
    update public.rate_counters set count = count - 1
     where ip_hash = p_ip_hash and bucket = 'hour' and window_start = v_hour_start;
    if v_inserted = 1 then
      delete from public.chat_sessions where id = p_session;
    end if;
    return jsonb_build_object('allowed', false, 'notice', 'rate_limited');
  end if;

  update public.chat_sessions
     set visitor_messages = visitor_messages + 1,
         in_flight_until  = now() + make_interval(secs => p_in_flight_seconds)
   where id = p_session
   returning visitor_messages into v_count;

  return jsonb_build_object('allowed', true, 'visitor_messages', v_count, 'nudge', v_count = p_nudge_at);
end;
$$;

-- --------------------------------------------------------------- begin_turn
-- One round trip: not_ready when no active version, else admit_message plus version id and history.
-- security definer: service_role may only read corpus_versions column-wise (D17).
-- History drops incomplete assistant turns and their question (D12) so replay stays alternating;
-- the limit applies after filtering and ordering is by id (a turn's rows share created_at).
create function public.begin_turn(
  p_session           uuid,
  p_ip_hash           text,
  p_session_max       int,
  p_nudge_at          int,
  p_per_hour          int,
  p_per_day           int,
  p_in_flight_seconds int,
  p_history_limit     int
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_version uuid;
  v_admit   jsonb;
  v_history jsonb;
begin
  -- `limit null` would return everything
  if p_history_limit is null or p_history_limit < 0 then
    raise exception 'invalid limit parameters';
  end if;

  select id into v_version from public.corpus_versions where status = 'active';
  if v_version is null then
    return jsonb_build_object('allowed', false, 'notice', 'not_ready');
  end if;

  v_admit := public.admit_message(
    p_session, p_ip_hash, p_session_max, p_nudge_at, p_per_hour, p_per_day, p_in_flight_seconds);
  if not (v_admit->>'allowed')::boolean then
    return v_admit;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('role', h.role, 'content', h.content) order by h.id), '[]'::jsonb)
    into v_history
    from (
      select m.id, m.role, m.content
        from (
          select id, role, content, complete,
                 lead(role)     over w as next_role,
                 lead(complete) over w as next_complete
            from public.chat_messages
           where session_id = p_session
          window w as (order by id)
        ) m
       where m.complete
         and not (m.role = 'user' and m.next_role = 'assistant' and not m.next_complete)
       order by m.id desc
       limit p_history_limit
    ) h;

  return v_admit || jsonb_build_object('version_id', v_version, 'history', v_history);
end;
$$;

-- ----------------------------------------------------------- finish_message
-- Call only for an admitted request (a `busy` one would release the running request's lock);
-- the 120 s lock outlasts the 90 s max turn.
create function public.finish_message(p_session uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.chat_sessions set in_flight_until = null where id = p_session;
end;
$$;

-- ----------------------------------------------------------- log_unanswered
-- D17; false when the session hit p_max rows, an open duplicate exists, or the session is unknown.
-- The session row lock keeps the cap race-free; the caller truncates and redacts the text.
create function public.log_unanswered(p_session uuid, p_question text, p_version uuid, p_max int)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  if p_max is null or p_max < 1 then
    raise exception 'invalid limit parameters';
  end if;

  perform 1 from public.chat_sessions where id = p_session for update;
  if not found then
    return false;
  end if;

  select count(*) into v_count from public.unanswered_questions where session_id = p_session;
  if v_count >= p_max then
    return false;
  end if;

  insert into public.unanswered_questions (session_id, question, corpus_version_id)
    values (p_session, p_question, p_version)
    on conflict (question) where status = 'new' do nothing;
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$$;

-- ----------------------------------------------------------- purge_old_chats
-- D30 retention: old sessions with messages, plus ended rate-counter windows; unanswered rows are kept.
-- Whole days count as 24 h so the cutoff ignores the session time zone.
create function public.purge_old_chats(p_retention_days int)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cutoff timestamptz;
  v_n      int;
  v_total  int := 0;
begin
  if p_retention_days is null or p_retention_days < 1 then
    raise exception 'invalid retention days';
  end if;
  v_cutoff := now() - make_interval(hours => p_retention_days * 24);

  delete from public.chat_messages m
   using public.chat_sessions s
   where m.session_id = s.id and s.created_at < v_cutoff;
  get diagnostics v_n = row_count;
  v_total := v_total + v_n;

  delete from public.chat_sessions where created_at < v_cutoff;
  get diagnostics v_n = row_count;
  v_total := v_total + v_n;

  delete from public.rate_counters
   where (bucket = 'hour' and window_start < date_trunc('hour', now(), 'UTC'))
      or (bucket = 'day'  and window_start < date_trunc('day', now(), 'UTC'));
  get diagnostics v_n = row_count;
  v_total := v_total + v_n;

  return v_total;
end;
$$;

-- ------------------------------------------------------- function privileges
revoke all on function
  public.admit_message(uuid, text, int, int, int, int, int),
  public.begin_turn(uuid, text, int, int, int, int, int, int),
  public.finish_message(uuid),
  public.log_unanswered(uuid, text, uuid, int),
  public.purge_old_chats(int)
  from public, anon, authenticated, service_role;

-- admit_message is deliberately not granted: begin_turn (security definer) calls it.
grant execute on function
  public.begin_turn(uuid, text, int, int, int, int, int, int),
  public.finish_message(uuid),
  public.log_unanswered(uuid, text, uuid, int),
  public.purge_old_chats(int)
  to service_role;
