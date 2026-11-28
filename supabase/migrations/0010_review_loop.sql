-- The review loop: save more of what the documents may not answer, with its context, and let the owner read and close it.
-- log_unanswered stays: the chat function deployed before this migration still calls it.

alter table public.unanswered_questions
  add column source text not null default 'not_in_corpus' check (source in ('not_in_corpus', 'judgement', 'no_sources')),
  add column previous_question text,
  add column reply text,
  add column times int not null default 1 check (times > 0),
  add column last_asked_at timestamptz not null default now();

-- False when the session has used its room or is unknown. A repeat of an open question is counted on its row.
create function public.record_question(
  p_session uuid, p_question text, p_version uuid, p_max int, p_source text, p_previous text, p_reply text
) returns boolean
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

  -- sure gaps and unsure ones have separate room, so greetings cannot crowd out a real gap
  select count(*) into v_count from public.unanswered_questions
    where session_id = p_session and (source = 'not_in_corpus') = (p_source = 'not_in_corpus');
  if v_count >= p_max then
    return false;
  end if;

  insert into public.unanswered_questions as q (session_id, question, corpus_version_id, source, previous_question, reply)
    values (p_session, p_question, p_version, p_source, p_previous, p_reply)
    on conflict (question) where status = 'new' do update set
      times = q.times + 1,
      last_asked_at = now(),
      corpus_version_id = excluded.corpus_version_id,
      previous_question = excluded.previous_question,
      reply = excluded.reply,
      -- the surest sign of a gap seen so far
      source = case
        when 'not_in_corpus' in (q.source, excluded.source) then 'not_in_corpus'
        when 'judgement' in (q.source, excluded.source) then 'judgement'
        else 'no_sources'
      end;
  return true;
end;
$$;

-- service_role has no privilege on the table: these are how the owner reads and closes questions
create function public.list_open_questions(p_limit int)
returns table (id bigint, question text, source text, times int, previous_question text, reply text, created_at timestamptz, last_asked_at timestamptz)
language sql
security definer
set search_path = ''
stable
as $$
  select q.id, q.question, q.source, q.times, q.previous_question, q.reply, q.created_at, q.last_asked_at
    from public.unanswered_questions q
   where q.status = 'new'
   order by q.times desc, q.last_asked_at desc, q.id desc
   limit greatest(p_limit, 0);
$$;

create function public.count_open_questions()
returns int
language sql
security definer
set search_path = ''
stable
as $$ select count(*)::int from public.unanswered_questions where status = 'new'; $$;

create function public.set_question_status(p_ids bigint[], p_status text)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  if p_status is null or p_status not in ('answered', 'ignored') then
    raise exception 'invalid status';
  end if;
  update public.unanswered_questions set status = p_status where id = any(p_ids) and status = 'new';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Counted from the first time asked, reviewed or not.
create function public.purge_old_questions(p_retention_days int)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  if p_retention_days is null or p_retention_days < 1 then
    raise exception 'invalid retention days';
  end if;
  delete from public.unanswered_questions where created_at < now() - make_interval(hours => p_retention_days * 24);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function
  public.record_question(uuid, text, uuid, int, text, text, text),
  public.list_open_questions(int),
  public.count_open_questions(),
  public.set_question_status(bigint[], text),
  public.purge_old_questions(int)
  from public, anon, authenticated, service_role;

grant execute on function
  public.record_question(uuid, text, uuid, int, text, text, text),
  public.list_open_questions(int),
  public.count_open_questions(),
  public.set_question_status(bigint[], text),
  public.purge_old_questions(int)
  to service_role;
