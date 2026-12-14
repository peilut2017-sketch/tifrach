-- 0007 — hardening found by Supabase's security advisor after the certificate migrations were installed. Idempotent.
-- Trigger functions are not meant to be called through the REST API.
revoke execute on function public.trg_students_index() from public, anon, authenticated;
-- a fixed search_path for the helper functions (they only use pg_catalog objects)
alter function public.cert_touch()        set search_path = public, pg_temp;
alter function public.safe_date(text)     set search_path = public, pg_temp;
alter function public.norm_phone(text)    set search_path = public, pg_temp;
alter function public.set_updated_at()    set search_path = public, pg_temp;
