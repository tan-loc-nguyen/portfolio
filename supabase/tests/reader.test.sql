-- Task 2.4 (D19, D21, D28): read-only reader role for the build and eval jobs.
--
-- corpus_reader sees ONLY the active corpus version, through public.active_corpus, and nothing else.
-- It is NOLOGIN in the migration (the password and LOGIN are set out of band), so these tests become
-- the role with `set local role` instead of connecting as it.
--
-- HOW THE ROLE IS EXERCISED. corpus_reader has no USAGE on the `extensions` schema (where pgTAP lives)
-- and must not get it, so pgTAP cannot be called while the role is switched. Instead the probes below
-- run a statement as the role and write the outcome (SQLSTATE or value) into a temp table; the
-- assertions then run after `reset role`. The temp objects are created before the switch and
-- the role gets only INSERT on the result table.
--
-- The tests do not apply migrations: run `pnpm db:reset` first. They assume no active corpus version
-- exists in the local database (a fresh reset has none) and roll back everything they create.
begin;
set local client_min_messages = warning; -- quiet "extension already exists" notice
create extension if not exists pgtap with schema extensions;
set local client_min_messages = notice;
select plan(78);

-- ---------------------------------------------------------------- the role
select has_role('corpus_reader', 'role corpus_reader exists');
select ok(
  (select not rolcanlogin from pg_roles where rolname = 'corpus_reader'),
  'corpus_reader is NOLOGIN in the migration (login and password are set out of band)'
);
select ok(
  (select not (rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls) from pg_roles where rolname = 'corpus_reader'),
  'corpus_reader has no superuser, createdb, createrole, replication or bypassrls attribute'
);
select is(
  (select rolconnlimit from pg_roles where rolname = 'corpus_reader'),
  5,
  'corpus_reader is limited to 5 connections'
);
select ok(
  (select 'default_transaction_read_only=on' = any(rolconfig) from pg_roles where rolname = 'corpus_reader'),
  'corpus_reader defaults to read-only transactions'
);
select ok(
  (select 'statement_timeout=30s' = any(rolconfig) from pg_roles where rolname = 'corpus_reader'),
  'corpus_reader has a 30 s statement timeout'
);
select ok(
  (select 'idle_in_transaction_session_timeout=60s' = any(rolconfig) from pg_roles where rolname = 'corpus_reader'),
  'corpus_reader has a 60 s idle-in-transaction timeout'
);

-- Role membership. corpus_reader must not inherit anything, and the API roles (PostgREST connects
-- as `authenticator` and switches to anon / authenticated / service_role) must not be able to become it.
-- Checked before the test-only grant to the session user further down.
select is(
  (select count(*) from pg_auth_members where member = 'corpus_reader'::regrole),
  0::bigint,
  'corpus_reader is a member of no role (inherits nothing)'
);
select is(
  (select count(*) from pg_auth_members where roleid = 'corpus_reader'::regrole and member <> 'postgres'::regrole),
  0::bigint,
  'only postgres (the creator, as admin) has any membership in corpus_reader'
);
select ok(not pg_has_role('authenticator', 'corpus_reader', 'member'), 'authenticator is not a member of corpus_reader');
select ok(not pg_has_role('anon', 'corpus_reader', 'member'), 'anon is not a member of corpus_reader');
select ok(not pg_has_role('authenticated', 'corpus_reader', 'member'), 'authenticated is not a member of corpus_reader');
select ok(not pg_has_role('service_role', 'corpus_reader', 'member'), 'service_role is not a member of corpus_reader');
-- The other direction. (`set role` cannot be probed here: it is checked against the session user, which is
-- postgres in this harness, not against corpus_reader.)
select is(
  (select coalesce(array_agg(r order by r), '{}') from unnest(array['postgres', 'authenticator', 'anon', 'authenticated', 'service_role', 'supabase_admin', 'pg_read_all_data']) r
    where pg_has_role('corpus_reader', r, 'member')),
  '{}'::text[],
  'corpus_reader can become no other role (not even through inheritance)'
);

-- ------------------------------------------------------------------- the view
select has_view('public', 'active_corpus', 'view public.active_corpus exists');
select columns_are(
  'public', 'active_corpus',
  array['version_id', 'content_hash', 'slug', 'type', 'title', 'url', 'frontmatter', 'body'],
  'active_corpus exposes exactly the active version id, content hash and document columns'
);
select ok(
  (select coalesce('security_barrier=true' = any(reloptions), false) from pg_class where oid = 'public.active_corpus'::regclass),
  'active_corpus is a security_barrier view'
);
-- The only grantee besides the owner is corpus_reader, with SELECT and nothing else.
select is(
  (select array_agg(g order by g)
     from (select pg_get_userbyid(a.grantee) || ':' || a.privilege_type || ':' || a.is_grantable as g
             from pg_class c, aclexplode(c.relacl) a
            where c.oid = 'public.active_corpus'::regclass
              and a.grantee <> c.relowner) x),
  array['corpus_reader:SELECT:false'],
  'active_corpus ACL: SELECT for corpus_reader only (no grant option, nobody else)'
);
select ok(
  not has_any_column_privilege('anon', 'public.active_corpus', 'select,insert,update,references')
  and not has_any_column_privilege('authenticated', 'public.active_corpus', 'select,insert,update,references'),
  'anon and authenticated hold no privilege on active_corpus (so the Supabase security-definer-view advisor, which only flags views they can select, stays quiet)'
);
select ok(
  not has_any_column_privilege('service_role', 'public.active_corpus', 'select,insert,update,references'),
  'service_role holds no privilege on active_corpus (it reads corpus_documents directly)'
);

-- No privilege on anything else in public: tables, views, sequences and every function, so a
-- table or RPC added by a later migration is covered by this test too.
select is(
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f') and c.relname <> 'active_corpus'
      and has_any_column_privilege('corpus_reader', c.oid, 'select,insert,update,references')),
  0::bigint,
  'corpus_reader holds no privilege on any other table or view in public'
);
select is(
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and case when c.relkind = 'S' then has_sequence_privilege('corpus_reader', c.oid, 'usage,select,update') else false end),
  0::bigint,
  'corpus_reader holds no privilege on any sequence in public'
);
select cmp_ok(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'),
  '>=', 13::bigint,
  'the function check below covers the RPCs of migrations 0001 to 0003'
);
select is(
  (select coalesce(array_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text), '{}')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and has_function_privilege('corpus_reader', p.oid, 'execute')),
  '{}'::text[],
  'corpus_reader can execute no function in public'
);
select ok(not has_schema_privilege('corpus_reader', 'public', 'create'), 'corpus_reader has no CREATE on schema public');
select ok(has_schema_privilege('corpus_reader', 'public', 'usage'), 'corpus_reader can use schema public (to name the view)');
select ok(not has_schema_privilege('corpus_reader', 'extensions', 'usage'), 'corpus_reader has no USAGE on schema extensions');
select ok(not has_database_privilege('corpus_reader', current_database(), 'create'), 'corpus_reader cannot create schemas');

-- ------------------------------------------------------------- probe helpers
create temp table probe_result (k text primary key, v text);
grant insert on probe_result to corpus_reader;

-- Run one statement as the current role; record 'ok' or the SQLSTATE.
create function pg_temp.probe_err(p_key text, p_sql text) returns void language plpgsql as $$
declare r text;
begin
  begin
    execute p_sql;
    r := 'ok';
  exception when others then
    r := sqlstate;
  end;
  insert into probe_result values (p_key, r);
end;
$$;

-- Run one single-value query as the current role; record the value or 'ERR:' || SQLSTATE.
create function pg_temp.probe_val(p_key text, p_sql text) returns void language plpgsql as $$
declare r text;
begin
  begin
    execute p_sql into r;
  exception when others then
    r := 'ERR:' || sqlstate;
  end;
  insert into probe_result values (p_key, coalesce(r, '<null>'));
end;
$$;

-- A function that records what it is shown. It is not leakproof, so without security_barrier the
-- planner may run it on documents of non-active versions before the view's own filter.
create temp table leaked (body text);
grant insert on leaked to corpus_reader;
create function pg_temp.leak(p_body text) returns boolean language plpgsql as $$
begin
  insert into leaked values (p_body);
  return true;
end;
$$;

-- The tests run as the postgres session user, whose membership in a role it created has no SET
-- option; give it one for the rest of this (rolled back) transaction.
grant corpus_reader to current_user with set true;

-- --------------------------------------------- no active version: view is empty
-- A draft and a ready version exist, an archived one comes later; none of them is visible.
insert into public.corpus_versions (id, note) values
  ('00000000-0000-0000-0000-0000000000a1', 'V1 first active, later archived'),
  ('00000000-0000-0000-0000-0000000000a2', 'V2 active'),
  ('00000000-0000-0000-0000-0000000000a3', 'V3 draft'),
  ('00000000-0000-0000-0000-0000000000a4', 'V4 ready');
insert into public.corpus_documents (version_id, slug, type, title, url, frontmatter, body) values
  ('00000000-0000-0000-0000-0000000000a1', 'v1-profile', 'profile', 'V1 profile', null, '{"n":1}', 'v1 body profile'),
  ('00000000-0000-0000-0000-0000000000a1', 'v1-skills', 'skills', 'V1 skills', null, '{}', 'v1 body skills'),
  ('00000000-0000-0000-0000-0000000000a2', 'v2-profile', 'profile', 'V2 profile', 'https://example.test/p', '{"anchor":"about"}', 'v2 body profile'),
  ('00000000-0000-0000-0000-0000000000a2', 'v2-project', 'project', 'V2 project', null, '{"tags":["a","b"]}', 'v2 body project'),
  ('00000000-0000-0000-0000-0000000000a3', 'v3-draft', 'blog', 'V3 draft', null, '{}', 'v3 DRAFT body'),
  ('00000000-0000-0000-0000-0000000000a4', 'v4-ready', 'blog', 'V4 ready', null, '{}', 'v4 READY body');
select public.record_eval_pass(
  '00000000-0000-0000-0000-0000000000a4',
  (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000a4'),
  '{}'::jsonb
);
select is(
  (select array_agg(status order by note) from public.corpus_versions),
  array['draft', 'draft', 'draft', 'ready']::text[],
  'setup: three drafts and one ready version, none active'
);

set local role corpus_reader;
select pg_temp.probe_val('empty_count', 'select count(*) from public.active_corpus');
reset role;
select is(
  (select v from probe_result where k = 'empty_count'),
  '0',
  'no active version: active_corpus is empty (a draft and a ready version are not visible)'
);

-- ----------------------------------------------------- one active, others hidden
-- V1 becomes active, then V2 replaces it (V1 -> archived). V3 stays draft, V4 stays ready.
select public.record_eval_pass(
  '00000000-0000-0000-0000-0000000000a1',
  (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000a1'),
  '{}'::jsonb
);
select public.activate_corpus_version('00000000-0000-0000-0000-0000000000a1');
select public.record_eval_pass(
  '00000000-0000-0000-0000-0000000000a2',
  (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000a2'),
  '{}'::jsonb
);
select public.activate_corpus_version('00000000-0000-0000-0000-0000000000a2');
select is(
  (select array_agg(status order by note) from public.corpus_versions),
  array['archived', 'active', 'draft', 'ready']::text[],
  'setup: V1 archived, V2 active, V3 draft, V4 ready'
);

set local role corpus_reader;
select pg_temp.probe_val('active_count', 'select count(*) from public.active_corpus');
select pg_temp.probe_val('active_slugs', 'select string_agg(slug, '','' order by slug) from public.active_corpus');
select pg_temp.probe_val('active_versions', 'select string_agg(distinct version_id::text, '','') from public.active_corpus');
select pg_temp.probe_val('active_hashes', 'select string_agg(distinct content_hash, '','') from public.active_corpus');
select pg_temp.probe_val('active_row', $$select to_jsonb(a)::text from public.active_corpus a where slug = 'v2-profile'$$);
select pg_temp.probe_val('hidden_count', $$select count(*) from public.active_corpus where slug in ('v1-profile', 'v1-skills', 'v3-draft', 'v4-ready')$$);
-- A non-leakproof function in the outer WHERE must only ever see rows of the active version.
-- Hash join forced so that, without security_barrier, the function is evaluated while scanning
-- corpus_documents (all versions); with the default plan on these tiny tables a nested loop would
-- hide the leak and the test would prove nothing.
set local enable_nestloop = off;
set local enable_mergejoin = off;
select pg_temp.probe_val('leak_rows', 'select count(*) from public.active_corpus where pg_temp.leak(body)');
reset enable_nestloop;
reset enable_mergejoin;
reset role;

select is((select v from probe_result where k = 'active_count'), '2', 'corpus_reader sees the 2 documents of the active version');
select is((select v from probe_result where k = 'active_slugs'), 'v2-profile,v2-project', 'only the active version''s slugs are visible');
select is(
  (select v from probe_result where k = 'active_versions'),
  '00000000-0000-0000-0000-0000000000a2',
  'version_id is the active version''s id'
);
select is(
  (select v from probe_result where k = 'active_hashes'),
  (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000a2'),
  'content_hash is the active version''s content hash'
);
select is(
  (select v::jsonb from probe_result where k = 'active_row'),
  jsonb_build_object(
    'version_id', '00000000-0000-0000-0000-0000000000a2',
    'content_hash', (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000a2'),
    'slug', 'v2-profile', 'type', 'profile', 'title', 'V2 profile',
    'url', 'https://example.test/p', 'frontmatter', '{"anchor":"about"}'::jsonb, 'body', 'v2 body profile'
  ),
  'a row carries version id, content hash, slug, type, title, url, frontmatter and body'
);
select is((select v from probe_result where k = 'hidden_count'), '0', 'archived, draft and ready documents are not visible, even when named');
select is((select v from probe_result where k = 'leak_rows'), '2', 'a filter function over the view returns the active rows');
select is(
  (select array_agg(body order by body) from leaked),
  array['v2 body profile', 'v2 body project']::text[],
  'security_barrier: a non-leakproof function is never shown a document of a non-active version'
);

-- ------------------------------------------------- reader cannot touch the tables
set local role corpus_reader;
select pg_temp.probe_err('sel_documents', 'select * from public.corpus_documents');
select pg_temp.probe_err('sel_versions', 'select * from public.corpus_versions');
select pg_temp.probe_err('sel_sessions', 'select * from public.chat_sessions');
select pg_temp.probe_err('sel_messages', 'select * from public.chat_messages');
select pg_temp.probe_err('sel_unanswered', 'select * from public.unanswered_questions');
select pg_temp.probe_err('sel_spend', 'select * from public.spend_entries');
select pg_temp.probe_err('sel_counters', 'select * from public.rate_counters');
select pg_temp.probe_err('sel_col', 'select status from public.corpus_versions');
select pg_temp.probe_err('sel_count', 'select count(*) from public.corpus_documents');
reset role;
select is((select v from probe_result where k = 'sel_documents'), '42501', 'corpus_reader cannot select corpus_documents');
select is((select v from probe_result where k = 'sel_versions'), '42501', 'corpus_reader cannot select corpus_versions');
select is((select v from probe_result where k = 'sel_sessions'), '42501', 'corpus_reader cannot select chat_sessions');
select is((select v from probe_result where k = 'sel_messages'), '42501', 'corpus_reader cannot select chat_messages');
select is((select v from probe_result where k = 'sel_unanswered'), '42501', 'corpus_reader cannot select unanswered_questions');
select is((select v from probe_result where k = 'sel_spend'), '42501', 'corpus_reader cannot select spend_entries');
select is((select v from probe_result where k = 'sel_counters'), '42501', 'corpus_reader cannot select rate_counters');
select is((select v from probe_result where k = 'sel_col'), '42501', 'corpus_reader cannot select a single column of corpus_versions');
select is((select v from probe_result where k = 'sel_count'), '42501', 'corpus_reader cannot even count corpus_documents');

-- ----------------------------------------------------------- no writes anywhere
set local role corpus_reader;
select pg_temp.probe_err('ins_documents', $$insert into public.corpus_documents (version_id, slug, type, title, body) values ('00000000-0000-0000-0000-0000000000a3', 'x', 'blog', 'x', 'x')$$);
select pg_temp.probe_err('upd_documents', $$update public.corpus_documents set body = 'pwned'$$);
select pg_temp.probe_err('del_documents', 'delete from public.corpus_documents');
select pg_temp.probe_err('trunc_documents', 'truncate public.corpus_documents');
select pg_temp.probe_err('ins_versions', $$insert into public.corpus_versions (note) values ('x')$$);
select pg_temp.probe_err('upd_versions', $$update public.corpus_versions set status = 'active'$$);
select pg_temp.probe_err('del_versions', 'delete from public.corpus_versions');
select pg_temp.probe_err('ins_messages', 'insert into public.chat_messages default values');
select pg_temp.probe_err('ins_unanswered', 'insert into public.unanswered_questions default values');
select pg_temp.probe_err('ins_spend', 'insert into public.spend_entries default values');
select pg_temp.probe_err('ins_counters', 'insert into public.rate_counters default values');
select pg_temp.probe_err('ins_sessions', 'insert into public.chat_sessions default values');
-- Through the view.
select pg_temp.probe_err('ins_view', $$insert into public.active_corpus (slug, type, title, body) values ('x', 'blog', 'x', 'x')$$);
select pg_temp.probe_err('upd_view', $$update public.active_corpus set body = 'pwned'$$);
select pg_temp.probe_err('del_view', 'delete from public.active_corpus');
reset role;
select isnt((select v from probe_result where k = 'ins_documents'), 'ok', 'corpus_reader cannot insert into corpus_documents');
select is((select v from probe_result where k = 'ins_documents'), '42501', 'insert into corpus_documents fails with permission denied');
select is((select v from probe_result where k = 'upd_documents'), '42501', 'corpus_reader cannot update corpus_documents');
select is((select v from probe_result where k = 'del_documents'), '42501', 'corpus_reader cannot delete from corpus_documents');
select is((select v from probe_result where k = 'trunc_documents'), '42501', 'corpus_reader cannot truncate corpus_documents');
select is((select v from probe_result where k = 'ins_versions'), '42501', 'corpus_reader cannot insert into corpus_versions');
select is((select v from probe_result where k = 'upd_versions'), '42501', 'corpus_reader cannot update corpus_versions');
select is((select v from probe_result where k = 'del_versions'), '42501', 'corpus_reader cannot delete from corpus_versions');
select is((select v from probe_result where k = 'ins_messages'), '42501', 'corpus_reader cannot insert into chat_messages');
select is((select v from probe_result where k = 'ins_unanswered'), '42501', 'corpus_reader cannot insert into unanswered_questions');
select is((select v from probe_result where k = 'ins_spend'), '42501', 'corpus_reader cannot insert into spend_entries');
select is((select v from probe_result where k = 'ins_counters'), '42501', 'corpus_reader cannot insert into rate_counters');
select is((select v from probe_result where k = 'ins_sessions'), '42501', 'corpus_reader cannot insert into chat_sessions');
select isnt((select v from probe_result where k = 'ins_view'), 'ok', 'corpus_reader cannot insert through active_corpus');
select isnt((select v from probe_result where k = 'upd_view'), 'ok', 'corpus_reader cannot update through active_corpus');
select isnt((select v from probe_result where k = 'del_view'), 'ok', 'corpus_reader cannot delete through active_corpus');
-- Nothing changed behind the probes (read as the owner).
select is((select count(*) from public.corpus_documents), 6::bigint, 'the document table is unchanged after the write attempts');
select is(
  (select array_agg(status order by note) from public.corpus_versions),
  array['archived', 'active', 'draft', 'ready']::text[],
  'the version table is unchanged after the write attempts'
);

-- ------------------------------------------------------------ no RPC, no DDL
set local role corpus_reader;
select pg_temp.probe_err('rpc_activate', $$select public.activate_corpus_version('00000000-0000-0000-0000-0000000000a4')$$);
select pg_temp.probe_err('rpc_spend', 'select public.month_spend()');
select pg_temp.probe_err('rpc_maintenance', 'select public.daily_maintenance(30, 10)');
select pg_temp.probe_err('rpc_clone', $$select public.clone_corpus_version('00000000-0000-0000-0000-0000000000a2', 'x')$$);
select pg_temp.probe_err('ddl_table', 'create table public.reader_made (id int)');
select pg_temp.probe_err('ddl_view', 'create view public.reader_view as select 1 as x');
select pg_temp.probe_err('ddl_function', 'create function public.reader_fn() returns int language sql as ''select 1''');
select pg_temp.probe_err('ddl_schema', 'create schema reader_schema');
reset role;
select is((select v from probe_result where k = 'rpc_activate'), '42501', 'corpus_reader cannot call activate_corpus_version');
select is((select v from probe_result where k = 'rpc_spend'), '42501', 'corpus_reader cannot call month_spend');
select is((select v from probe_result where k = 'rpc_maintenance'), '42501', 'corpus_reader cannot call daily_maintenance');
select is((select v from probe_result where k = 'rpc_clone'), '42501', 'corpus_reader cannot call clone_corpus_version');
select is((select v from probe_result where k = 'ddl_table'), '42501', 'corpus_reader cannot create a table in public');
select is((select v from probe_result where k = 'ddl_view'), '42501', 'corpus_reader cannot create a view in public');
select is((select v from probe_result where k = 'ddl_function'), '42501', 'corpus_reader cannot create a function in public');
select is((select v from probe_result where k = 'ddl_schema'), '42501', 'corpus_reader cannot create a schema');

-- ------------------------------------------- other roles cannot read the view
set local role anon;
select throws_ok('select * from public.active_corpus', '42501', null, 'anon cannot select active_corpus');
reset role;
set local role authenticated;
select throws_ok('select * from public.active_corpus', '42501', null, 'authenticated cannot select active_corpus');
reset role;
set local role service_role;
select throws_ok('select * from public.active_corpus', '42501', null, 'service_role cannot select active_corpus (it reads corpus_documents directly)');
select lives_ok('select count(*) from public.corpus_documents', 'service_role can still read corpus_documents');
reset role;

select * from finish();
rollback;
