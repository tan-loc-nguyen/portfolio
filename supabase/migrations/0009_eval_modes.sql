-- Spec 7.5: a version records full, partial or skipped for its content hash. eval_passed_at is set only by a passing run,
-- and only a full pass writes eval_full_fingerprint, which the deploy warnings compare against.

alter table public.corpus_versions
  add column eval_mode text check (eval_mode in ('full', 'partial', 'skipped')),
  add column eval_cases text[],
  add column eval_full_fingerprint text;

-- every pass recorded before this migration was a full run
update public.corpus_versions
   set eval_mode = 'full', eval_full_fingerprint = eval_fingerprint
 where eval_passed_at is not null;

-- one pass gate, which always records the mode
drop function public.record_eval_pass(uuid, text, jsonb, text);
drop function public.record_eval_pass(uuid, text, jsonb);
drop function public.record_active_eval_pass(uuid, text, text, jsonb);

-- shared checks of both draft gates: locks the row and returns it
create function public.lock_draft_for_eval(p_version uuid, p_hash text)
returns public.corpus_versions
language plpgsql
set search_path = ''
as $$
declare
  v public.corpus_versions;
begin
  select * into v from public.corpus_versions where id = p_version for update;
  if not found then
    raise exception 'corpus version % not found', p_version;
  end if;
  if v.status <> 'draft' then
    raise exception 'corpus version % is %; only a draft can record an eval pass or skip', p_version, v.status;
  end if;
  if v.content_hash is null then
    raise exception 'corpus version % has no documents (empty content hash)', p_version;
  end if;
  if p_hash is distinct from v.content_hash then
    raise exception 'eval hash does not match the content hash of corpus version %', p_version;
  end if;
  return v;
end;
$$;

create function public.assert_eval_pass_args(p_fingerprint text, p_mode text, p_cases text[])
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'the eval fingerprint must be 64 lowercase hex characters (sha-256)';
  end if;
  if p_mode is null or p_mode not in ('full', 'partial') then
    raise exception 'the mode of a pass must be full or partial';
  end if;
  if coalesce(cardinality(p_cases), 0) = 0 then
    raise exception 'a pass must list the case ids it ran';
  end if;
end;
$$;

-- draft -> ready with a passing run
create function public.record_eval_pass(p_version uuid, p_hash text, p_report jsonb, p_fingerprint text, p_mode text, p_cases text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_eval_pass_args(p_fingerprint, p_mode, p_cases);
  perform public.lock_draft_for_eval(p_version, p_hash);
  update public.corpus_versions
     set eval_content_hash     = p_hash,
         eval_passed_at        = now(),
         eval_report           = p_report,
         eval_fingerprint      = p_fingerprint,
         eval_mode             = p_mode,
         eval_cases            = p_cases,
         eval_full_fingerprint = case when p_mode = 'full' then p_fingerprint end,
         status                = 'ready'
   where id = p_version;
end;
$$;

-- draft -> ready without a run: recorded as skipped, never as a pass
create function public.record_eval_skip(p_version uuid, p_hash text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.lock_draft_for_eval(p_version, p_hash);
  update public.corpus_versions
     set eval_content_hash = p_hash,
         eval_mode         = 'skipped',
         eval_cases        = '{}',
         status            = 'ready'
   where id = p_version;
end;
$$;

-- re-evaluating the ACTIVE version: same content, new fingerprint; a partial run keeps the last full fingerprint
create function public.record_active_eval_pass(p_version uuid, p_hash text, p_fingerprint text, p_report jsonb, p_mode text, p_cases text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.corpus_versions;
begin
  perform public.assert_eval_pass_args(p_fingerprint, p_mode, p_cases);
  select * into v from public.corpus_versions where id = p_version for update;
  if not found then
    raise exception 'corpus version % not found', p_version;
  end if;
  if v.status <> 'active' then
    raise exception 'corpus version % is %; only the active version can record an eval pass this way', p_version, v.status;
  end if;
  if v.content_hash is null or p_hash is distinct from v.content_hash then
    raise exception 'eval hash does not match the content hash of corpus version %', p_version;
  end if;

  update public.corpus_versions
     set eval_content_hash     = p_hash,
         eval_passed_at        = now(),
         eval_report           = p_report,
         eval_fingerprint      = p_fingerprint,
         eval_mode             = p_mode,
         eval_cases            = p_cases,
         eval_full_fingerprint = case when p_mode = 'full' then p_fingerprint else eval_full_fingerprint end
   where id = p_version;
end;
$$;

-- previous active -> archived; the current content needs a passing run or an explicit skip (incl. rollback)
create or replace function public.activate_corpus_version(p_version uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.corpus_versions;
begin
  select * into v from public.corpus_versions where id = p_version for update;
  if not found then
    raise exception 'corpus version % not found', p_version;
  end if;
  if v.status = 'active' then
    raise exception 'corpus version % is already active', p_version;
  end if;
  if v.content_hash is null
     or v.eval_content_hash is distinct from v.content_hash
     or (v.eval_passed_at is null and v.eval_mode is distinct from 'skipped') then
    raise exception 'corpus version % has no passing eval for its current content (and no recorded skip)', p_version;
  end if;

  update public.corpus_versions set status = 'archived' where status = 'active';
  update public.corpus_versions set status = 'active', activated_at = now() where id = p_version;
end;
$$;

revoke all on function
  public.lock_draft_for_eval(uuid, text),
  public.assert_eval_pass_args(text, text, text[]),
  public.record_eval_pass(uuid, text, jsonb, text, text, text[]),
  public.record_eval_skip(uuid, text),
  public.record_active_eval_pass(uuid, text, text, jsonb, text, text[])
  from public, anon, authenticated;

grant execute on function
  public.record_eval_pass(uuid, text, jsonb, text, text, text[]),
  public.record_eval_skip(uuid, text),
  public.record_active_eval_pass(uuid, text, text, jsonb, text, text[])
  to service_role;
