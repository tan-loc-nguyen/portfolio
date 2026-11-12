-- D19 (amended 2026-11-20): an eval pass is recorded against a fingerprint = corpus content + prompt + model.
-- Additive: the 3-argument record_eval_pass stays (it never sets a fingerprint, so it can never satisfy the deploy check).

alter table public.corpus_versions add column eval_fingerprint text;

-- draft -> ready, as the 3-argument gate, and records the fingerprint in the same transaction.
create function public.record_eval_pass(p_version uuid, p_hash text, p_report jsonb, p_fingerprint text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'the eval fingerprint must be 64 lowercase hex characters (sha-256)';
  end if;
  perform public.record_eval_pass(p_version, p_hash, p_report);
  update public.corpus_versions set eval_fingerprint = p_fingerprint where id = p_version;
end;
$$;

-- Re-evaluating the ACTIVE version after a prompt, tool, config or model change: same content, new fingerprint.
create function public.record_active_eval_pass(p_version uuid, p_hash text, p_fingerprint text, p_report jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.corpus_versions;
begin
  if p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'the eval fingerprint must be 64 lowercase hex characters (sha-256)';
  end if;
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
     set eval_content_hash = p_hash,
         eval_fingerprint  = p_fingerprint,
         eval_passed_at    = now(),
         eval_report       = p_report
   where id = p_version;
end;
$$;

revoke all on function
  public.record_eval_pass(uuid, text, jsonb, text),
  public.record_active_eval_pass(uuid, text, text, jsonb)
  from public, anon, authenticated;

grant execute on function
  public.record_eval_pass(uuid, text, jsonb, text),
  public.record_active_eval_pass(uuid, text, text, jsonb)
  to service_role;
