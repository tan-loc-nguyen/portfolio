-- Task 2.1 (D17): versioned corpus with a database-enforced eval gate.
begin;
set local client_min_messages = warning; -- quiet "extension already exists" notice
create extension if not exists pgtap with schema extensions;
set local client_min_messages = notice;
select plan(65);

-- Fixed ids so the steps below can run as service_role (which may not set ids).
-- A, B, C, D are drafts; E is used for the delete rules.
insert into public.corpus_versions (id, note) values
  ('00000000-0000-0000-0000-00000000000a', 'A'),
  ('00000000-0000-0000-0000-00000000000b', 'B'),
  ('00000000-0000-0000-0000-00000000000c', 'C'),
  ('00000000-0000-0000-0000-00000000000d', 'D'),
  ('00000000-0000-0000-0000-00000000000e', 'E');

-- ---------------------------------------------------------------- structure
select has_table('public', 'corpus_versions', 'corpus_versions exists');
select has_table('public', 'corpus_documents', 'corpus_documents exists');
select col_is_pk('public', 'corpus_documents', array['version_id', 'slug'], 'documents are keyed by (version_id, slug)');
select ok((select relrowsecurity from pg_class where oid = 'public.corpus_versions'::regclass), 'RLS enabled on corpus_versions');
select ok((select relrowsecurity from pg_class where oid = 'public.corpus_documents'::regclass), 'RLS enabled on corpus_documents');
select policies_are('public', 'corpus_versions', array[]::name[], 'corpus_versions has no policies');
select policies_are('public', 'corpus_documents', array[]::name[], 'corpus_documents has no policies');
select is(
  (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000a'),
  null,
  'an empty draft has no content hash'
);

-- ------------------------------------------------- anon / authenticated roles
set local role anon;
select throws_ok('select * from public.corpus_versions', '42501', null, 'anon cannot select corpus_versions');
select throws_ok('select * from public.corpus_documents', '42501', null, 'anon cannot select corpus_documents');
select throws_ok(
  $$select public.activate_corpus_version('00000000-0000-0000-0000-00000000000a')$$,
  '42501', null, 'anon cannot call activate_corpus_version'
);
reset role;
set local role authenticated;
select throws_ok('select * from public.corpus_versions', '42501', null, 'authenticated cannot select corpus_versions');
select throws_ok('select * from public.corpus_documents', '42501', null, 'authenticated cannot select corpus_documents');
select throws_ok(
  $$select public.record_eval_pass('00000000-0000-0000-0000-00000000000a', 'x', '{}')$$,
  '42501', null, 'authenticated cannot call record_eval_pass'
);
reset role;
select ok(
  not has_function_privilege('anon', 'public.clone_corpus_version(uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.clone_corpus_version(uuid, text)', 'execute'),
  'anon and authenticated cannot call clone_corpus_version'
);
select ok(
  has_function_privilege('service_role', 'public.record_eval_pass(uuid, text, jsonb)', 'execute')
  and has_function_privilege('service_role', 'public.activate_corpus_version(uuid)', 'execute')
  and has_function_privilege('service_role', 'public.clone_corpus_version(uuid, text)', 'execute'),
  'service_role can call all three functions'
);
select ok(
  (select prosecdef from pg_proc where oid = 'public.record_eval_pass(uuid, text, jsonb)'::regprocedure)
  and (select prosecdef from pg_proc where oid = 'public.activate_corpus_version(uuid)'::regprocedure)
  and not (select prosecdef from pg_proc where oid = 'public.clone_corpus_version(uuid, text)'::regprocedure),
  'gate functions are security definer, clone is not'
);
select ok(
  (select bool_and(proconfig @> array['search_path=""'])
     from pg_proc where pronamespace = 'public'::regnamespace
      and proname in ('record_eval_pass', 'activate_corpus_version', 'clone_corpus_version',
                      'corpus_documents_guard', 'corpus_documents_rehash', 'corpus_versions_guard_delete')),
  'every corpus function pins search_path to empty'
);

-- ------------------------------------------- everything below runs as service_role
set local role service_role;

-- service_role cannot move a version through the lifecycle by hand
select throws_ok(
  $$update public.corpus_versions set status = 'active' where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null, 'service_role cannot set status directly'
);
select throws_ok(
  $$update public.corpus_versions set eval_passed_at = now() where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null, 'service_role cannot set eval_passed_at directly'
);
select throws_ok(
  $$update public.corpus_versions set content_hash = 'x' where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null, 'service_role cannot set content_hash directly'
);
select throws_ok(
  $$insert into public.corpus_versions (status) values ('active')$$,
  '42501', null, 'service_role cannot insert a version as active'
);
select lives_ok(
  $$update public.corpus_versions set note = 'A (renamed)' where id = '00000000-0000-0000-0000-00000000000a'$$,
  'service_role can edit a draft note'
);

-- ------------------------------------------------------------------ hashing
insert into public.corpus_documents (version_id, slug, type, title, url, frontmatter, body) values
  ('00000000-0000-0000-0000-00000000000a', 'b-doc', 'profile', 'Title B', 'https://example.com/b', '{}', 'Body B'),
  ('00000000-0000-0000-0000-00000000000a', 'a-doc', 'experience', 'Title A', null, '{"k": 1}', 'Body A');

select is(
  (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000a'),
  'f94d4e105fdfee79eac01b9da147d24cd66f911a957f0214a950773dcbc6877e',
  'content_hash matches the spec formula (docs ordered by slug, null url as empty)'
);

do $$
begin
  perform set_config('t.hash_a1', (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000a'), true);
end $$;

update public.corpus_documents set body = 'Body A edited'
 where version_id = '00000000-0000-0000-0000-00000000000a' and slug = 'a-doc';
select isnt(
  (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000a'),
  current_setting('t.hash_a1'),
  'editing a draft document changes the hash'
);

update public.corpus_documents set body = 'Body A'
 where version_id = '00000000-0000-0000-0000-00000000000a' and slug = 'a-doc';
select is(
  (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000a'),
  current_setting('t.hash_a1'),
  'reverting the edit restores the hash'
);

delete from public.corpus_documents
 where version_id = '00000000-0000-0000-0000-00000000000a' and slug = 'b-doc';
select isnt(
  (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000a'),
  current_setting('t.hash_a1'),
  'deleting a draft document changes the hash'
);
insert into public.corpus_documents (version_id, slug, type, title, url, frontmatter, body)
  values ('00000000-0000-0000-0000-00000000000a', 'b-doc', 'profile', 'Title B', 'https://example.com/b', '{}', 'Body B');
select is(
  (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000a'),
  current_setting('t.hash_a1'),
  'insertion order does not change the hash'
);

insert into public.corpus_documents (version_id, slug, type, title, url, frontmatter, body)
  values ('00000000-0000-0000-0000-00000000000b', 'md', 'project', 'T', null, '{}', E'back\\slash \\n and **markdown**');
select ok(
  (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000b') ~ '^[0-9a-f]{64}$',
  'a body containing backslashes hashes without error'
);
delete from public.corpus_documents where version_id = '00000000-0000-0000-0000-00000000000b';
select is(
  (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000b'),
  null,
  'removing the last document clears the hash again'
);

-- ------------------------------------------- the eval gate on a never-evaluated draft
select throws_like(
  $$select public.activate_corpus_version('00000000-0000-0000-0000-00000000000a')$$,
  '%passing eval%',
  'activate on a never-evaluated draft throws'
);
select throws_like(
  $$select public.record_eval_pass('00000000-0000-0000-0000-00000000000a', 'stale-hash', '{"ok": true}')$$,
  '%hash%',
  'record_eval_pass with a stale hash throws'
);
select throws_like(
  $$select public.record_eval_pass('00000000-0000-0000-0000-00000000000b', null, '{"ok": true}')$$,
  '%hash%',
  'record_eval_pass cannot pass an empty corpus (null hash)'
);
select throws_like(
  $$select public.record_eval_pass('00000000-0000-0000-0000-0000000000ff', 'x', '{}')$$,
  '%not found%',
  'record_eval_pass on an unknown version throws'
);
select is(
  (select status from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000a'),
  'draft',
  'failed gate calls leave the draft a draft'
);

-- --------------------------------------------------------- record_eval_pass
select lives_ok(
  format($$select public.record_eval_pass('00000000-0000-0000-0000-00000000000a', %L, '{"passed": 25}')$$, current_setting('t.hash_a1')),
  'record_eval_pass with the matching hash succeeds'
);
select results_eq(
  $$select status, eval_content_hash = content_hash, eval_passed_at is not null, eval_report::text
      from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000a'$$,
  $$values ('ready'::text, true, true, '{"passed": 25}'::text)$$,
  'record_eval_pass marks it ready and records hash, time and report'
);
select throws_like(
  format($$select public.record_eval_pass('00000000-0000-0000-0000-00000000000a', %L, '{}')$$, current_setting('t.hash_a1')),
  '%draft%',
  'record_eval_pass only works on a draft'
);

-- --------------------------------------------------------------- immutability
select throws_like(
  $$insert into public.corpus_documents (version_id, slug, type, title, frontmatter, body)
    values ('00000000-0000-0000-0000-00000000000a', 'new', 'skills', 'T', '{}', 'x')$$,
  '%immutable%', 'inserting into a ready version throws'
);
select throws_like(
  $$update public.corpus_documents set body = 'tampered'
     where version_id = '00000000-0000-0000-0000-00000000000a' and slug = 'a-doc'$$,
  '%immutable%', 'editing a document of a ready version throws'
);
select throws_like(
  $$delete from public.corpus_documents where version_id = '00000000-0000-0000-0000-00000000000a'$$,
  '%immutable%', 'deleting a document of a ready version throws'
);
select throws_like(
  $$update public.corpus_documents set version_id = '00000000-0000-0000-0000-00000000000c'
     where version_id = '00000000-0000-0000-0000-00000000000a' and slug = 'a-doc'$$,
  '%immutable%', 'moving a document out of a ready version throws'
);
select throws_like(
  $$insert into public.corpus_documents (version_id, slug, type, title, frontmatter, body)
    values ('00000000-0000-0000-0000-00000000000c', 'x', 'skills', 'T', '{}', 'x')$$ ||
  $$; update public.corpus_documents set version_id = '00000000-0000-0000-0000-00000000000a' where version_id = '00000000-0000-0000-0000-00000000000c'$$,
  '%immutable%', 'moving a document into a ready version throws'
);
select is(
  (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000a'),
  current_setting('t.hash_a1'),
  'the ready version hash is untouched by the failed edits'
);

-- ------------------------------------------------- activation, archive, rollback
select lives_ok(
  $$select public.activate_corpus_version('00000000-0000-0000-0000-00000000000a')$$,
  'activating an evaluated (ready) version works'
);
select results_eq(
  $$select status, activated_at is not null from public.corpus_versions
     where id = '00000000-0000-0000-0000-00000000000a'$$,
  $$values ('active'::text, true)$$,
  'the activated version is active with activated_at set'
);
select throws_like(
  $$update public.corpus_documents set body = 'tampered'
     where version_id = '00000000-0000-0000-0000-00000000000a' and slug = 'a-doc'$$,
  '%immutable%', 'documents of an active version are immutable'
);
select throws_like(
  $$select public.activate_corpus_version('00000000-0000-0000-0000-00000000000a')$$,
  '%already active%',
  'activating the active version again throws'
);

-- Version B: evaluate it, then activate it; A must be archived.
insert into public.corpus_documents (version_id, slug, type, title, frontmatter, body)
  values ('00000000-0000-0000-0000-00000000000b', 'only', 'profile', 'B title', '{}', 'B body');
select public.record_eval_pass(
  '00000000-0000-0000-0000-00000000000b',
  (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000b'),
  '{"passed": 26}'
);
select public.activate_corpus_version('00000000-0000-0000-0000-00000000000b');
select results_eq(
  $$select id::text, status from public.corpus_versions
     where id in ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b') order by note$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::text, 'archived'::text),
           ('00000000-0000-0000-0000-00000000000b', 'active')$$,
  'activating B archives A and activates B'
);
select is(
  (select count(*)::int from public.corpus_versions where status = 'active'),
  1,
  'exactly one version is active'
);

-- Rollback: A passed an eval and its hash still matches, so it can come back.
select lives_ok(
  $$select public.activate_corpus_version('00000000-0000-0000-0000-00000000000a')$$,
  're-activating an archived version that passed works'
);
select results_eq(
  $$select note, status from public.corpus_versions where status in ('active', 'archived') order by note$$,
  $$values ('A (renamed)'::text, 'active'::text), ('B', 'archived')$$,
  'rollback swaps the active and archived versions'
);

-- ------------------------------------------------------------------- clone
select throws_like(
  $$select public.clone_corpus_version('00000000-0000-0000-0000-0000000000ff', 'x')$$,
  '%not found%',
  'cloning an unknown version throws'
);
select lives_ok(
  $$select public.clone_corpus_version('00000000-0000-0000-0000-00000000000a', 'clone of A')$$,
  'cloning the active version works'
);
select results_eq(
  $$select status, content_hash = (select content_hash from public.corpus_versions
                                    where id = '00000000-0000-0000-0000-00000000000a'),
          eval_passed_at is null, eval_content_hash is null,
          (select count(*)::int from public.corpus_documents d where d.version_id = v.id)
      from public.corpus_versions v where note = 'clone of A'$$,
  $$values ('draft'::text, true, true, true, 2)$$,
  'the clone is a fresh draft with the same documents and hash, and no eval'
);
select lives_ok(
  $$update public.corpus_documents set body = 'edited in clone'
     where slug = 'a-doc' and version_id = (select id from public.corpus_versions where note = 'clone of A')$$,
  'a cloned draft is editable'
);
select is(
  (select body from public.corpus_documents
    where version_id = '00000000-0000-0000-0000-00000000000a' and slug = 'a-doc'),
  'Body A',
  'editing the clone leaves the source untouched'
);
select throws_like(
  $$select public.activate_corpus_version((select id from public.corpus_versions where note = 'clone of A'))$$,
  '%passing eval%',
  'the edited clone cannot be activated without its own eval'
);

-- A stale eval can never activate: an evaluated draft whose hash drifted is not possible
-- (documents are frozen once ready), so check the hash comparison itself as the owner.
reset role;
update public.corpus_versions set content_hash = 'drifted' where id = '00000000-0000-0000-0000-00000000000b';
set local role service_role;
select throws_like(
  $$select public.activate_corpus_version('00000000-0000-0000-0000-00000000000b')$$,
  '%passing eval%',
  'a version whose hash no longer matches its eval cannot be activated'
);

-- ------------------------------------------------------------------ deletes
insert into public.corpus_documents (version_id, slug, type, title, frontmatter, body)
  values ('00000000-0000-0000-0000-00000000000e', 'x', 'skills', 'T', '{}', 'x');
select lives_ok(
  $$delete from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000e'$$,
  'a draft version can be deleted'
);
select is(
  (select count(*)::int from public.corpus_documents where version_id = '00000000-0000-0000-0000-00000000000e'),
  0,
  'deleting a draft cascades to its documents'
);
select throws_like(
  $$delete from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000a'$$,
  '%draft%',
  'an active version cannot be deleted'
);
select throws_like(
  $$delete from public.corpus_versions where id = '00000000-0000-0000-0000-00000000000b'$$,
  '%draft%',
  'an archived version cannot be deleted'
);

-- ------------------------------------------------- one-active index, as owner
reset role;
select throws_ok(
  $$update public.corpus_versions set status = 'active' where id = '00000000-0000-0000-0000-00000000000b'$$,
  '23505', null, 'the database itself refuses a second active version'
);
select throws_ok(
  $$update public.corpus_versions set status = 'bogus' where id = '00000000-0000-0000-0000-00000000000b'$$,
  '23514', null, 'status is limited to draft, ready, active, archived'
);

select * from finish();
rollback;
