-- Chat sessions, messages, abuse limits, unanswered-question log, retention
-- (spec D16 handoff counters, D17 knowledge loop, D18 abuse protection, D30 history, D32 in-flight lock).
--
-- The numbers (12 / 6 / 20 / 50 / 120 s / 24 / 3 / 7) live in LIMITS (packages/shared/src/limits.ts)
-- and arrive as function parameters; nothing here defaults to them.
--
-- Access model: RLS is enabled with NO policies on every table and anon / authenticated have no
-- privileges. The Edge Function (service_role) reaches the data through the functions below; the
-- one direct grant is INSERT on chat_messages, because saving the two turns of a message is
-- a plain insert. Everything else about sessions, counters and the unanswered log goes through
-- security definer functions.

-- ------------------------------------------------------------------- tables
-- One row per browser session id (D16 / D18). ip_hash is the salted hash, never the IP.
create table public.chat_sessions (
  id               uuid primary key,
  ip_hash          text not null,
  visitor_messages int not null default 0 check (visitor_messages >= 0),
  in_flight_until  timestamptz,
  created_at       timestamptz not null default now()
);

-- The server's own copy of the conversation (D30): the model is only ever fed from here.
-- content is the Anthropic message content (a string or an array of blocks), stored as given.
-- complete = false marks an answer cut short (stream died, refusal); see begin_turn for how it is replayed.
create table public.chat_messages (
  id                bigint generated always as identity primary key,
  session_id        uuid not null references public.chat_sessions (id) on delete cascade,
  role              text not null check (role in ('user', 'assistant')),
  content           jsonb not null,
  corpus_version_id uuid references public.corpus_versions (id),
  complete          boolean not null default true,
  created_at        timestamptz not null default now()
);

-- Per hashed IP, per UTC window (D18). A window row exists only while its window can still matter.
create table public.rate_counters (
  ip_hash      text not null,
  bucket       text not null check (bucket in ('hour', 'day')),
  window_start timestamptz not null,
  count        int not null default 0 check (count >= 0),
  primary key (ip_hash, bucket, window_start)
);

-- D17. session_id is kept for the per-session cap and is set to null when the session is purged
-- (D30): the question outlives the conversation, the link to it does not. reason is left for
-- whoever extends the log; log_unanswered has no reason parameter.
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
-- One open row per distinct question; also what makes log_unanswered's duplicate check race-free.
create unique index unanswered_questions_new_question_key
  on public.unanswered_questions (question) where status = 'new';

alter table public.chat_sessions enable row level security;
alter table public.chat_messages enable row level security;
alter table public.rate_counters enable row level security;
alter table public.unanswered_questions enable row level security;

-- ---------------------------------------------------------------- privileges
-- Supabase still hands TRUNCATE / REFERENCES / TRIGGER / MAINTAIN to every role on new tables:
-- take it all back, then grant only what is needed.
revoke all on table
  public.chat_sessions, public.chat_messages, public.rate_counters, public.unanswered_questions
  from public, anon, authenticated, service_role;

-- Saving a turn is one insert of two rows (user + assistant). No select / update / delete: the app
-- cannot read chats back in bulk (a leaked service key must not expose every visitor's chat); the
-- only read path is begin_turn, which needs a session id. Retention deletes through purge_old_chats.
grant insert on public.chat_messages to service_role;

-- ------------------------------------------------------------ admit_message
-- Internal helper of begin_turn (not granted to anyone). Decides whether one visitor message may
-- start, and if so counts it and takes the in-flight lock.
--
-- CONCURRENCY. Every request for a session passes through the row lock below, so two requests
-- of one session are strictly serialized:
--   1. `insert ... on conflict (id) do nothing` creates the session; a concurrent insert of the
--      same id waits for the first transaction to finish, then does nothing.
--   2. `select ... for update` takes the session's row lock and holds it to commit. A request that
--      waited re-reads the row after the winner committed (READ COMMITTED), so it sees the winner's
--      in_flight_until and gets `busy`. Check and set of the lock are therefore one atomic step:
--      two concurrent requests cannot both pass.
--   3. The per-IP counters are incremented with a single guarded upsert
--      (`on conflict do update set count = count + 1 where count < limit`): the row lock makes the
--      read-compare-write atomic, so N parallel requests from one IP admit exactly `limit` of them,
--      across sessions. A refused request changes nothing (the zero-row result IS the refusal).
-- Lock order is always session row -> hour row -> day row, so no two requests can deadlock.
--
-- SESSION IDS ARE BEARER TOKENS. A session id supplied together with a different ip_hash than the
-- one that created the session is accepted by design: the session keeps its original ip_hash, the
-- counters are charged to the caller's ip_hash, and the per-session limits follow the id. Knowing
-- a (random) id is what grants access to that session; the Edge Function must only accept v4 UUIDs.
--
-- COUNTING (decision log, Task 2.2). Checks run in the order busy -> session_limit -> rate_limited,
-- and a refusal consumes nothing: only an admitted message increments visitor_messages and the hour
-- and day counters. When the hour counter passes but the day counter refuses, the hour increment is
-- taken back inside the same transaction. A refused request that had to create the session row
-- (only possible for rate_limited) removes it again, so a limited IP cannot fill the table with
-- empty sessions.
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
  -- A null or non-positive limit would silently disable it (`x >= null` is never true): fail closed.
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
    -- Deleted by a concurrent purge between the two statements (a session older than the retention).
    raise exception 'chat session % disappeared', p_session;
  end if;

  if v_session.in_flight_until > now() then
    return jsonb_build_object('allowed', false, 'notice', 'busy');
  end if;

  if v_session.visitor_messages >= p_session_max then
    return jsonb_build_object('allowed', false, 'notice', 'session_limit');
  end if;

  -- Hour, then day. No row returned = the guard refused (limit reached).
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
-- One round trip for the Edge Function: no active corpus version -> not_ready (nothing counted, no
-- session created); otherwise admit_message, and when allowed the active version id plus the history.
--
-- The session id is a bearer token, accepted with any ip_hash (see SESSION IDS on admit_message).
--
-- security definer: it reads corpus_versions, which service_role may only read column-wise (D17).
--
-- HISTORY (decision log, Task 2.2). The server's own copy, oldest first, the most recent
-- p_history_limit messages (a count of messages, not turns; LIMITS.historyTurns = 24 is even, so the
-- window starts on a user message). An assistant message with complete = false (stream died after
-- partial text, refusal; D12 "nothing partial is presented as a complete answer") is NOT returned,
-- and neither is the question it was meant to answer: replaying half an answer as the model's own
-- finished turn (possibly ending in a dangling tool call) would poison the next answer, and the
-- visitor's retry re-asks the question anyway. Dropping the pair keeps the history strictly
-- alternating user / assistant. The limit applies after that filtering. Ordered by id: the two
-- rows of one turn are inserted in one statement and share created_at.
-- The message being admitted is not in the history (the caller saves it after the answer).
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
  -- `limit null` would return everything.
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
-- Releases the in-flight lock. The caller must call it only for a request that was admitted (a
-- `busy` request holds nothing; calling it would release the lock of the request that is running).
-- The lock (120 s) is longer than the longest possible turn (90 s), so a finished request cannot
-- clear the lock of a later one.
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
-- D17: records a question the corpus could not answer. False (nothing inserted) when the session
-- already has p_max rows (any status), when an open duplicate of the question exists (any session),
-- or when the session is unknown. The session row is locked so two parallel calls cannot both pass
-- the cap; the duplicate check is the partial unique index, which is race-free by itself.
-- The caller truncates and redacts the text first (D17); the database stores what it is given.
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
-- D30 retention. Deletes sessions created more than p_retention_days ago with their messages, and
-- the rate counters of windows that have ended (they can no longer affect any limit, and keeping
-- per-IP-hash history longer than needed buys nothing). Unanswered questions are kept (their
-- session_id becomes null). Returns the number of rows deleted (sessions + messages + counters).
-- Whole days are counted as 24 h so the cutoff does not depend on the session time zone.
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
