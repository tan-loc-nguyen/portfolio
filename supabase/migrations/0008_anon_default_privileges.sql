-- A table or sequence added by a later migration gets no anon privilege by default (Supabase grants anon ALL on new
-- objects in public). Functions stay executable by PUBLIC: each migration still revokes them (reader.test.sql checks).

alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke all on functions from anon;
