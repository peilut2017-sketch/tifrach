-- 0010 — a new user type "certs" (אישורי תלמיד בלבד): may only produce student certificates.
-- The role lives in the app's own user list (app_state), like the others. Here the database side:
-- an "issuer" may read the certificate types (to choose from) — and nothing else of the certificates module
-- (no settings, no request log, no phone-line prompts, no audit log). Creating certificates goes through the
-- `certificates` Edge Function, which accepts this role for preview / issue / its own download links only. Idempotent.
create or replace function public.is_cert_issuer() returns boolean
language sql stable security definer set search_path = public
as $$ select coalesce((select public.app_role()) in ('superadmin', 'admin', 'editor', 'certs'), false) $$;
revoke execute on function public.is_cert_issuer() from public, anon;
grant execute on function public.is_cert_issuer() to authenticated, service_role;

drop policy if exists "certificate_types staff read" on public.certificate_types;
drop policy if exists "certificate_types issuer read" on public.certificate_types;
create policy "certificate_types issuer read" on public.certificate_types for select to authenticated using ((select public.is_cert_issuer()));
