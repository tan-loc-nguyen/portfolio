-- The active corpus is public (the page renders it, the bot quotes it): the build and the eval job read it with
-- the publishable (anon) key over PostgREST. Supersedes the corpus_reader role of 0004 (D21).
-- Owner-rights view (not security_invoker): anon gets this view only, never the base tables.

grant select on public.active_corpus to anon;
-- Supabase default privileges leave anon UPDATE on the identity sequences
revoke all on all sequences in schema public from anon;

-- also succeeds where the role never had a login or no longer exists
do $$
begin
  if exists (select from pg_roles where rolname = 'corpus_reader') then
    revoke all on table public.active_corpus from corpus_reader;
    revoke usage on schema public from corpus_reader;
    drop role corpus_reader;
  end if;
end;
$$;
