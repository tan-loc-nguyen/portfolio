-- Read-only access to the active corpus for the site build and eval job (D19, D21, D28).
-- NOLOGIN, no password in the repo: the owner enables login out of band (README).
-- Owner-rights view (not security_invoker) so the role never touches the closed tables.

do $$
begin
  if not exists (select from pg_roles where rolname = 'corpus_reader') then
    create role corpus_reader;
  end if;
end;
$$;

-- superuser/replication/bypassrls clauses are rejected for the migration role; defaults are off
alter role corpus_reader nologin nocreatedb nocreaterole connection limit 5;
alter role corpus_reader set default_transaction_read_only = on;
alter role corpus_reader set statement_timeout = '30s';
alter role corpus_reader set idle_in_transaction_session_timeout = '60s';

-- ---------------------------------------------------------------------- view
-- security_barrier: the active-only filter must run before caller functions
create view public.active_corpus
  with (security_barrier = true)
as
select
  v.id            as version_id,
  v.content_hash  as content_hash,
  d.slug          as slug,
  d.type          as type,
  d.title         as title,
  d.url           as url,
  d.frontmatter   as frontmatter,
  d.body          as body
from public.corpus_documents d
join public.corpus_versions v on v.id = d.version_id
where v.status = 'active';

-- ---------------------------------------------------------------- privileges
-- Supabase default privileges grant API roles access; revoke them
revoke all on table public.active_corpus from public, anon, authenticated, service_role;
grant select on public.active_corpus to corpus_reader;
grant usage on schema public to corpus_reader;
