-- D19 (amended 2026-11-20): an eval pass is recorded against a fingerprint (corpus content + prompt + model).
begin;
set local client_min_messages = warning;
create extension if not exists pgtap with schema extensions;
set local client_min_messages = notice;
select plan(22);

-- A: a draft with a full pass; B: a draft with a partial pass; C: never evaluated.
insert into public.corpus_versions (id, note) values
  ('00000000-0000-0000-0000-0000000000a1', 'A'),
  ('00000000-0000-0000-0000-0000000000b1', 'B'),
  ('00000000-0000-0000-0000-0000000000c1', 'C');
insert into public.corpus_documents (version_id, slug, type, title, frontmatter, body) values
  ('00000000-0000-0000-0000-0000000000a1', 'a-doc', 'skills', 'T', '{}', 'alpha'),
  ('00000000-0000-0000-0000-0000000000b1', 'b-doc', 'skills', 'T', '{}', 'beta'),
  ('00000000-0000-0000-0000-0000000000c1', 'c-doc', 'skills', 'T', '{}', 'gamma');
select set_config('t.hash_a', (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000a1'), true);
select set_config('t.hash_b', (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000b1'), true);
select set_config('t.fp1', repeat('a', 64), true);
select set_config('t.fp2', repeat('b', 64), true);

-- ---------------------------------------------------------------- structure and privileges
select has_column('public', 'corpus_versions', 'eval_fingerprint', 'corpus_versions has eval_fingerprint');
select ok(
  has_function_privilege('service_role', 'public.record_eval_pass(uuid, text, jsonb, text, text, text[])', 'execute')
  and has_function_privilege('service_role', 'public.record_active_eval_pass(uuid, text, text, jsonb, text, text[])', 'execute'),
  'service_role may call both fingerprint gate functions'
);
select ok(
  not has_function_privilege('anon', 'public.record_eval_pass(uuid, text, jsonb, text, text, text[])', 'execute')
  and not has_function_privilege('authenticated', 'public.record_eval_pass(uuid, text, jsonb, text, text, text[])', 'execute')
  and not has_function_privilege('anon', 'public.record_active_eval_pass(uuid, text, text, jsonb, text, text[])', 'execute')
  and not has_function_privilege('authenticated', 'public.record_active_eval_pass(uuid, text, text, jsonb, text, text[])', 'execute'),
  'anon and authenticated cannot call them'
);
select ok(
  (select prosecdef from pg_proc where oid = 'public.record_eval_pass(uuid, text, jsonb, text, text, text[])'::regprocedure)
  and (select prosecdef from pg_proc where oid = 'public.record_active_eval_pass(uuid, text, text, jsonb, text, text[])'::regprocedure),
  'both are security definer (service_role may not write eval_* columns itself)'
);

set local role service_role;

-- ---------------------------------------------------------------- record_eval_pass
select throws_like(
  format($$select public.record_eval_pass('00000000-0000-0000-0000-0000000000a1', %L, '{}', 'not-a-hash', 'full', '{c}')$$, current_setting('t.hash_a')),
  '%fingerprint%', 'a fingerprint that is not 64 lowercase hex characters is refused'
);
select throws_like(
  $$select public.record_eval_pass('00000000-0000-0000-0000-0000000000a1', 'x', '{}', repeat('a', 64), 'full', '{c}')$$,
  '%does not match%', 'a stale content hash is still refused'
);
select throws_like(
  format($$select public.record_eval_pass('00000000-0000-0000-0000-0000000000a1', %L, '{}', null, 'full', '{c}')$$, current_setting('t.hash_a')),
  '%fingerprint%', 'a null fingerprint is refused'
);
select results_eq(
  $$select status, eval_fingerprint from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000a1'$$,
  $$values ('draft'::text, null::text)$$,
  'failed calls leave the draft untouched'
);
select lives_ok(
  format($$select public.record_eval_pass('00000000-0000-0000-0000-0000000000a1', %L, '{"passed": 1}', current_setting('t.fp1'), 'full', '{c}')$$, current_setting('t.hash_a')),
  'the gate accepts a matching hash and a valid fingerprint'
);
select results_eq(
  $$select status, eval_fingerprint, eval_content_hash = content_hash, eval_passed_at is not null
      from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000a1'$$,
  format($$values ('ready'::text, %L::text, true, true)$$, repeat('a', 64)),
  'it marks the version ready and records hash, fingerprint and time'
);

-- ---------------------------------------------------------------- a partial pass never writes the full fingerprint
select lives_ok(
  format($$select public.record_eval_pass('00000000-0000-0000-0000-0000000000b1', %L, '{}', repeat('c', 64), 'partial', '{c}')$$, current_setting('t.hash_b')),
  'a partial pass is accepted'
);
select is(
  (select eval_full_fingerprint from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000b1'),
  null,
  'and it leaves the full fingerprint null (so it can never satisfy the deploy check)'
);

-- ---------------------------------------------------------------- record_active_eval_pass
select throws_like(
  format($$select public.record_active_eval_pass('00000000-0000-0000-0000-0000000000a1', %L, %L, '{}', 'full', '{c}')$$, current_setting('t.hash_a'), current_setting('t.fp2')),
  '%only the active version%', 'a ready (not active) version cannot be re-recorded this way'
);
select lives_ok(
  $$select public.activate_corpus_version('00000000-0000-0000-0000-0000000000a1')$$,
  'version A becomes active'
);
select throws_like(
  format($$select public.record_active_eval_pass('00000000-0000-0000-0000-0000000000a1', 'stale', %L, '{}', 'full', '{c}')$$, current_setting('t.fp2')),
  '%does not match%', 'a stale content hash is refused'
);
select throws_like(
  format($$select public.record_active_eval_pass('00000000-0000-0000-0000-0000000000a1', %L, 'nope', '{}', 'full', '{c}')$$, current_setting('t.hash_a')),
  '%fingerprint%', 'a malformed fingerprint is refused'
);
select throws_like(
  $$select public.record_active_eval_pass('00000000-0000-0000-0000-0000000000ff', 'x', repeat('a', 64), '{}', 'full', '{c}')$$,
  '%not found%', 'an unknown version is refused'
);
select lives_ok(
  format($$select public.record_active_eval_pass('00000000-0000-0000-0000-0000000000a1', %L, %L, '{"passed": 2}', 'full', '{c}')$$, current_setting('t.hash_a'), current_setting('t.fp2')),
  'the active version can record a new fingerprint for the same content'
);
select results_eq(
  $$select status, eval_fingerprint, eval_report::text from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000a1'$$,
  format($$values ('active'::text, %L::text, '{"passed": 2}'::text)$$, repeat('b', 64)),
  'it updates the fingerprint and report and leaves the version active'
);
select throws_like(
  format($$select public.record_active_eval_pass('00000000-0000-0000-0000-0000000000c1', %L, %L, '{}', 'full', '{c}')$$, current_setting('t.hash_a'), current_setting('t.fp1')),
  '%only the active version%', 'a draft cannot use the active path'
);

reset role;
set local role anon;
select throws_ok(
  $$select public.record_active_eval_pass('00000000-0000-0000-0000-0000000000a1', 'x', repeat('a', 64), '{}', 'full', '{c}')$$,
  '42501', null, 'anon cannot call record_active_eval_pass'
);
reset role;
set local role authenticated;
select throws_ok(
  $$select public.record_eval_pass('00000000-0000-0000-0000-0000000000c1', 'x', '{}', repeat('a', 64), 'full', '{c}')$$,
  '42501', null, 'authenticated cannot call record_eval_pass'
);
reset role;

select * from finish();
rollback;
