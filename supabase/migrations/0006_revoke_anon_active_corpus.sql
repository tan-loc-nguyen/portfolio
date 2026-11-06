-- The site build and the eval job read the active corpus with the service role: anon reads nothing again.
-- Supersedes the anon grant of 0005. Owner-rights view: service_role gets this view only, never the base tables.

revoke all on table public.active_corpus from anon, authenticated;
grant select on public.active_corpus to service_role;
