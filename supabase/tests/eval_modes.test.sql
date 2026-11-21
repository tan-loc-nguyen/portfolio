-- Spec 7.5: a version records full, partial or skipped for its content hash; only a full pass writes the full fingerprint.
begin;
set local client_min_messages = warning;
create extension if not exists pgtap with schema extensions;
set local client_min_messages = notice;
select plan(17);

-- A: skipped; B: partial; C: never recorded; D: full, then rechecked as partial.
insert into public.corpus_versions (id, note) values
  ('00000000-0000-0000-0000-0000000000a9', 'A'),
  ('00000000-0000-0000-0000-0000000000b9', 'B'),
  ('00000000-0000-0000-0000-0000000000c9', 'C'),
  ('00000000-0000-0000-0000-0000000000d9', 'D');
insert into public.corpus_documents (version_id, slug, type, title, frontmatter, body)
  select id, 'doc', 'skills', 'T', '{}', note from public.corpus_versions where note in ('A', 'B', 'C', 'D');
select set_config('t.hash_a', (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000a9'), true);
select set_config('t.hash_b', (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000b9'), true);
select set_config('t.hash_d', (select content_hash from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000d9'), true);

select ok(
  not has_function_privilege('anon', 'public.record_eval_skip(uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.record_eval_skip(uuid, text)', 'execute')
  and has_function_privilege('service_role', 'public.record_eval_skip(uuid, text)', 'execute'),
  'only service_role may record a skip'
);
select ok(
  to_regprocedure('public.record_eval_pass(uuid, text, jsonb)') is null
  and to_regprocedure('public.record_eval_pass(uuid, text, jsonb, text)') is null
  and to_regprocedure('public.record_active_eval_pass(uuid, text, text, jsonb)') is null,
  'no gate records a pass without a mode'
);

set local role service_role;

select throws_like(
  $$select public.record_eval_skip('00000000-0000-0000-0000-0000000000a9', 'stale')$$,
  '%does not match%', 'a skip with a stale content hash is refused'
);
select lives_ok(
  format($$select public.record_eval_skip('00000000-0000-0000-0000-0000000000a9', %L)$$, current_setting('t.hash_a')),
  'a skip is recorded for a draft'
);
select results_eq(
  $$select status, eval_mode, eval_passed_at is null, eval_content_hash = content_hash, eval_report is null, eval_full_fingerprint is null
      from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000a9'$$,
  $$values ('ready'::text, 'skipped'::text, true, true, true, true)$$,
  'skip record makes a draft ready without eval_passed_at'
);
select throws_like(
  $$insert into public.corpus_documents (version_id, slug, type, title, body) values ('00000000-0000-0000-0000-0000000000a9', 'x', 'blog', 'X', 'x')$$,
  '%immutable%', 'documents of a skipped version are immutable'
);
select lives_ok(
  $$select public.activate_corpus_version('00000000-0000-0000-0000-0000000000a9')$$,
  'activate accepts skipped'
);
select throws_like(
  $$select public.activate_corpus_version('00000000-0000-0000-0000-0000000000c9')$$,
  '%no passing eval%', 'activate refuses a version with no record'
);

select throws_like(
  format($$select public.record_eval_pass('00000000-0000-0000-0000-0000000000b9', %L, '{}', repeat('a', 64), 'skipped', '{a}')$$, current_setting('t.hash_b')),
  '%mode%', 'a pass can only be full or partial'
);
select throws_like(
  format($$select public.record_eval_pass('00000000-0000-0000-0000-0000000000b9', %L, '{}', repeat('a', 64), 'partial', '{}')$$, current_setting('t.hash_b')),
  '%case%', 'a pass must list the cases it ran'
);
select lives_ok(
  format($$select public.record_eval_pass('00000000-0000-0000-0000-0000000000b9', %L, '{}', repeat('a', 64), 'partial', '{a,b}')$$, current_setting('t.hash_b')),
  'a partial pass is recorded'
);
select results_eq(
  $$select status, eval_mode, eval_cases, eval_passed_at is not null, eval_fingerprint, eval_full_fingerprint
      from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000b9'$$,
  $$values ('ready'::text, 'partial'::text, '{a,b}'::text[], true, repeat('a', 64), null::text)$$,
  'a partial pass does not write the full fingerprint'
);

select lives_ok(
  format($$select public.record_eval_pass('00000000-0000-0000-0000-0000000000d9', %L, '{}', repeat('d', 64), 'full', '{a}')$$, current_setting('t.hash_d')),
  'a full pass is recorded'
);
select public.activate_corpus_version('00000000-0000-0000-0000-0000000000d9');
select lives_ok(
  format($$select public.record_active_eval_pass('00000000-0000-0000-0000-0000000000d9', %L, repeat('e', 64), '{}', 'partial', '{b}')$$, current_setting('t.hash_d')),
  'a partial recheck of the active version is recorded'
);
select results_eq(
  $$select eval_mode, eval_cases, eval_fingerprint, eval_full_fingerprint from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000d9'$$,
  $$values ('partial'::text, '{b}'::text[], repeat('e', 64), repeat('d', 64))$$,
  'a partial recheck keeps the last full fingerprint'
);
select lives_ok(
  format($$select public.record_active_eval_pass('00000000-0000-0000-0000-0000000000d9', %L, repeat('f', 64), '{}', 'full', '{a}')$$, current_setting('t.hash_d')),
  'a full recheck is recorded'
);
select results_eq(
  $$select eval_mode, eval_full_fingerprint from public.corpus_versions where id = '00000000-0000-0000-0000-0000000000d9'$$,
  $$values ('full'::text, repeat('f', 64))$$,
  'a full recheck writes the full fingerprint'
);

select * from finish();
rollback;
