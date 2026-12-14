-- 0008 — website certificates: a "download" delivery (no e-mail) and the text as edited on screen before issuing. Idempotent.
alter table public.certificate_requests
  add column if not exists text_override text,                       -- the wording edited by staff on the issue screen (web only); empty = the saved template
  add column if not exists edited        boolean not null default false;

do $$
begin
  alter table public.certificate_requests drop constraint if exists certificate_requests_delivery_kind_check;
  alter table public.certificate_requests add constraint certificate_requests_delivery_kind_check
    check (delivery_kind in ('student', 'office', 'typed', 'download'));
end $$;
