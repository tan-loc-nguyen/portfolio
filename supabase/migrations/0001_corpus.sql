-- Versioned corpus with a database-enforced eval gate (spec D17).
--
-- A version is an immutable snapshot of the whole corpus. Lifecycle:
--   draft -> ready (eval passed for this exact content_hash) -> active -> archived
-- Exactly one version is active. The gate lives in the functions below; service_role
-- is deliberately NOT allowed to write status / eval columns directly.
--
-- Access model: RLS is enabled with NO policies on both tables, and anon / authenticated
-- have no privileges. Only service_role (and, later, a dedicated reader role) touches data.

create table public.corpus_versions (
  id                uuid primary key default gen_random_uuid(),
  status            text not null default 'draft'
                      check (status in ('draft', 'ready', 'active', 'archived')),
  note              text,
  content_hash      text,
  eval_content_hash text,
  eval_passed_at    timestamptz,
  eval_report       jsonb,
  created_at        timestamptz not null default now(),
  activated_at      timestamptz
);

-- At most one active version.
create unique index corpus_versions_one_active on public.corpus_versions (status) where status = 'active';

-- Columns that feed the content hash are NOT NULL: a null would silently drop out of the
-- concatenation and let different content hash the same.
create table public.corpus_documents (
  version_id  uuid not null references public.corpus_versions (id) on delete cascade,
  slug        text not null,
  type        text not null,
  title       text not null,
  url         text,
  frontmatter jsonb not null default '{}',
  body        text not null,
  primary key (version_id, slug)
);

alter table public.corpus_versions enable row level security;
alter table public.corpus_documents enable row level security;

-- ---------------------------------------------------------------- privileges
-- Supabase's default privileges hand every new public object to anon / authenticated /
-- service_role; take it all back, then grant only what is needed.
revoke all on table public.corpus_versions, public.corpus_documents
  from public, anon, authenticated, service_role;

grant select on public.corpus_versions, public.corpus_documents to service_role;
grant insert, update, delete on public.corpus_documents to service_role;
-- Versions: service_role may create a draft (note only), rename it and delete drafts.
-- status / content_hash / eval_* / activated_at change only through the functions below.
grant insert (note), update (note) on public.corpus_versions to service_role;
grant delete on public.corpus_versions to service_role;

-- ------------------------------------------------------------ immutability
-- Rejects any change to the documents of a version that is not a draft. Locks the version
-- row so a concurrent record_eval_pass / activate cannot interleave with an edit.
-- security definer: it must lock and read the versions table, which service_role may not.
create function public.corpus_documents_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id     uuid;
  v_status text;
begin
  for v_id in
    select distinct x
      from unnest(array[
        case when tg_op in ('UPDATE', 'DELETE') then old.version_id end,
        case when tg_op in ('INSERT', 'UPDATE') then new.version_id end
      ]) as x
     where x is not null
     order by x
  loop
    select status into v_status from public.corpus_versions where id = v_id for update;
    -- No row: the version itself is being deleted (cascade), which is only allowed for drafts.
    if v_status is not null and v_status <> 'draft' then
      raise exception 'corpus version % is % and its documents are immutable', v_id, v_status;
    end if;
  end loop;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger corpus_documents_guard
  before insert or update or delete on public.corpus_documents
  for each row execute function public.corpus_documents_guard();

-- ------------------------------------------------------------------ hashing
-- Keeps corpus_versions.content_hash equal to the hash of the version's documents.
-- The hashed text is the jsonb array of [slug, type, title, url, frontmatter, body] rows,
-- ordered by slug (byte order, so it does not depend on the database collation). JSON
-- encoding makes the serialization injective: content cannot shift across a field or
-- document boundary and keep its hash, and a null url stays distinct from ''. (jsonb_agg
-- returns the rows as given; frontmatter is jsonb, so its text form is canonical.)
-- convert_to(..., 'UTF8') rather than a ::bytea cast, which would parse backslashes as escapes.
-- No documents -> null hash (nothing to evaluate).
-- security definer: content_hash is not writable by service_role.
create function public.corpus_documents_rehash()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  for v_id in
    select distinct x
      from unnest(array[
        case when tg_op in ('UPDATE', 'DELETE') then old.version_id end,
        case when tg_op in ('INSERT', 'UPDATE') then new.version_id end
      ]) as x
     where x is not null
  loop
    update public.corpus_versions v
       set content_hash = (
         select encode(sha256(convert_to(
                  jsonb_agg(jsonb_build_array(d.slug, d.type, d.title, d.url, d.frontmatter, d.body)
                            order by d.slug collate "C")::text,
                  'UTF8')), 'hex')
           from public.corpus_documents d
          where d.version_id = v.id)
     where v.id = v_id;
  end loop;
  return null;
end;
$$;

create trigger corpus_documents_rehash
  after insert or update or delete on public.corpus_documents
  for each row execute function public.corpus_documents_rehash();

-- Only drafts can be deleted: history (ready / active / archived) is kept.
create function public.corpus_versions_guard_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status <> 'draft' then
    raise exception 'corpus version % is % and cannot be deleted; only a draft can', old.id, old.status;
  end if;
  return old;
end;
$$;

create trigger corpus_versions_guard_delete
  before delete on public.corpus_versions
  for each row execute function public.corpus_versions_guard_delete();

-- ---------------------------------------------------------------- the gate
-- draft -> ready. Fails unless the hash the eval ran on is still the version's hash.
create function public.record_eval_pass(p_version uuid, p_hash text, p_report jsonb)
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
  if v.status <> 'draft' then
    raise exception 'corpus version % is %; only a draft can record an eval pass', p_version, v.status;
  end if;
  if v.content_hash is null then
    raise exception 'corpus version % has no documents (empty content hash)', p_version;
  end if;
  if p_hash is distinct from v.content_hash then
    raise exception 'eval hash does not match the content hash of corpus version %', p_version;
  end if;

  update public.corpus_versions
     set eval_content_hash = p_hash,
         eval_passed_at    = now(),
         eval_report       = p_report,
         status            = 'ready'
   where id = p_version;
end;
$$;

-- Makes a version active (previous active -> archived), in one transaction. Fails unless the
-- version has a passing eval for exactly its current content: covers ready versions and
-- archived ones that once passed (rollback).
create function public.activate_corpus_version(p_version uuid)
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
  if v.eval_passed_at is null
     or v.content_hash is null
     or v.eval_content_hash is distinct from v.content_hash then
    raise exception 'corpus version % has no passing eval for its current content', p_version;
  end if;

  update public.corpus_versions set status = 'archived' where status = 'active';
  update public.corpus_versions set status = 'active', activated_at = now() where id = p_version;
end;
$$;

-- New draft with a copy of the documents of p_from (any status). No eval carries over.
-- security invoker: it only uses what service_role may already do (insert a draft + documents).
create function public.clone_corpus_version(p_from uuid, p_note text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_new uuid;
begin
  if not exists (select 1 from public.corpus_versions where id = p_from) then
    raise exception 'corpus version % not found', p_from;
  end if;

  insert into public.corpus_versions (note) values (p_note) returning id into v_new;
  insert into public.corpus_documents (version_id, slug, type, title, url, frontmatter, body)
    select v_new, slug, type, title, url, frontmatter, body
      from public.corpus_documents
     where version_id = p_from;
  return v_new;
end;
$$;

-- ------------------------------------------------------- function privileges
revoke all on function
  public.corpus_documents_guard(),
  public.corpus_documents_rehash(),
  public.corpus_versions_guard_delete(),
  public.record_eval_pass(uuid, text, jsonb),
  public.activate_corpus_version(uuid),
  public.clone_corpus_version(uuid, text)
  from public, anon, authenticated;

grant execute on function
  public.record_eval_pass(uuid, text, jsonb),
  public.activate_corpus_version(uuid),
  public.clone_corpus_version(uuid, text)
  to service_role;
