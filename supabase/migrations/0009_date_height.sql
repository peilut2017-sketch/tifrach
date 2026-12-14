-- 0009 — a separate height for the date line on the certificate (pt from the top edge of the page). Empty = the date flows with the text. Idempotent.
alter table public.cert_settings
  add column if not exists date_top int check (date_top is null or date_top between 0 and 842);
