-- 0006 — private Storage bucket for the weekly backups written by the `maintenance` Edge Function.
-- No policies on purpose: with RLS on storage.objects and nothing granted, only the service role (the function) can read or write it.
-- Safe to run more than once; skipped where Storage is not installed (plain Postgres in tests).
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public) values ('backups', 'backups', false) on conflict (id) do update set public = false;
  end if;
end $$;
