-- Read-only access to the ACTIVE corpus for the site build and the eval job (spec D19, D21, D28).
--
-- Those jobs read the active version over a plain Postgres connection (CORPUS_READER_DATABASE_URL)
-- and must never hold the service-role key. They connect as corpus_reader, which can do exactly one
-- thing: select from public.active_corpus.
--
-- THE ROLE. NOLOGIN here and no password anywhere in the repo: the owner enables login out of band
-- per environment (README, "Corpus reader role"). Besides having no write or DDL privilege (the real
-- protection), it gets defence in depth that only applies once it can log in: read-only
-- transactions by default, statement and idle-in-transaction timeouts, a small connection limit.
-- (A session can undo default_transaction_read_only; privileges are what hold, tested in
-- supabase/tests/reader.test.sql.) It is a member of no role, and no role (in particular
-- `authenticator`, which PostgREST connects as and which can switch to anon / authenticated /
-- service_role) is a member of it, so the API cannot become it.
--
-- THE VIEW. corpus_reader has no privilege on the base tables, and they have RLS enabled with no
-- policies, so the view must run with its OWNER's rights (Postgres default, security_invoker off):
-- that is what lets the role read through the view while the tables stay closed to it. The view
-- itself is the access rule: it returns the documents of the one version whose status is 'active',
-- never a draft, ready or archived one, and never a column beyond the ones listed.
--   * security_barrier: without it the planner may push a caller's WHERE function down below the
--     view's own filter, so a (non-leakproof) function could be shown documents of non-active
--     versions. With it, the active-only filter always runs first (tested with a recording function).
--   * Supabase's security-definer-view advisor (lint 0010) flags a view that anon or authenticated
--     can select; this one grants them nothing, and service_role nothing either (it reads
--     corpus_documents directly), so the advisor stays quiet and PostgREST exposes nothing.
-- security_invoker = on is not an option: the role would then need table privileges and RLS policies,
-- which is exactly the access this migration avoids.

do $$
begin
  if not exists (select from pg_roles where rolname = 'corpus_reader') then
    create role corpus_reader;
  end if;
end;
$$;

-- No superuser / replication / bypassrls clause: the migration role is not a superuser and Postgres
-- rejects those clauses for it. CREATE ROLE's defaults already leave them off (tested).
alter role corpus_reader nologin nocreatedb nocreaterole connection limit 5;
alter role corpus_reader set default_transaction_read_only = on;
alter role corpus_reader set statement_timeout = '30s';
alter role corpus_reader set idle_in_transaction_session_timeout = '60s';

-- ---------------------------------------------------------------------- view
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
-- Supabase's default privileges hand every new public object to anon / authenticated /
-- service_role; take it all back, then grant only what is needed.
revoke all on table public.active_corpus from public, anon, authenticated, service_role;
grant select on public.active_corpus to corpus_reader;
grant usage on schema public to corpus_reader;
