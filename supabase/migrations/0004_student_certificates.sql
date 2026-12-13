-- ════════════════════════════════════════════════════════════════
-- Migration 0004 — student certificates (web + Yemot phone line)
-- ════════════════════════════════════════════════════════════════
-- What this adds (nothing existing is altered or deleted):
--   • app_role()             — the caller's role, read from the app's own user list
--   • students_index         — read-only projection of the students (DB.fundraisers
--                              inside app_state) for indexed phone lookups
--   • certificate_types      — types of certificate + eligibility rules (editable in the UI)
--   • cert_settings          — single-row settings (office e-mail, daily limit, IVR knobs…)
--   • certificate_requests   — every request: pending → done / failed / blocked / not_found
--   • ivr_sessions           — per-call state (the server is stateless)
--   • ivr_prompts            — spoken prompts: TTS text or a recorded file path
--   • cert_audit_log         — who changed what (settings, types, prompts, roles)
--   • private Storage buckets: `certificates` (PDFs) and `letterhead` (logo/signature/stamp)
--
-- Security model: RLS on every table. The anonymous role gets nothing. Staff are the
-- signed-in users whose role in the app's user list is superadmin/admin/editor
-- ("secretary" = editor). Writes to settings/types/prompts need admin. Requests, sessions,
-- the student projection and the audit log are written ONLY by the server (service role
-- bypasses RLS) or by triggers. The IVR secret is NOT stored here: it is the IVR_KEY env var.
-- ════════════════════════════════════════════════════════════════

-- ── 1. the caller's role (the app keeps roles inside the app_state blob) ──
create or replace function public.app_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select u->>'role'
  from public.app_state s,
       jsonb_array_elements(coalesce(s.data->'users', '[]'::jsonb)) u
  where s.id = 'main'
    and lower(coalesce(u->>'email', u->>'username', '')) = lower(coalesce(auth.jwt()->>'email', ''))
    and coalesce(u->>'email', u->>'username', '') <> ''
  limit 1
$$;
revoke execute on function public.app_role() from public, anon;
grant execute on function public.app_role() to authenticated, service_role;

create or replace function public.is_cert_staff() returns boolean
language sql stable security definer set search_path = public
as $$ select coalesce((select public.app_role()) in ('superadmin', 'admin', 'editor'), false) $$;
create or replace function public.is_cert_admin() returns boolean
language sql stable security definer set search_path = public
as $$ select coalesce((select public.app_role()) in ('superadmin', 'admin'), false) $$;
revoke execute on function public.is_cert_staff(), public.is_cert_admin() from public, anon;
grant execute on function public.is_cert_staff(), public.is_cert_admin() to authenticated, service_role;

-- ── 2. generic helpers ──
create or replace function public.cert_touch() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

create or replace function public.safe_date(t text) returns date
language plpgsql immutable as $$
begin
  if t is null or t !~ '^\d{4}-\d{2}-\d{2}$' then return null; end if;
  return t::date;
exception when others then return null;
end $$;

-- digits only, 972… → 0…
create or replace function public.norm_phone(t text) returns text
language sql immutable as $$
  select nullif(regexp_replace(regexp_replace(coalesce(t, ''), '\D', '', 'g'), '^972', '0'), '')
$$;

-- ── 3. students_index: projection of DB.fundraisers (source of truth stays in app_state) ──
create table if not exists public.students_index (
  student_id          text primary key,
  id_number           text,
  id_kind             text not null default 'id' check (id_kind in ('id', 'passport')),
  first_name          text not null default '',
  last_name           text not null default '',
  shiur               text,
  status              text not null default 'פעיל',
  birth_date          date,
  is_adult_override   boolean,
  email               text,
  phones              text[] not null default '{}',
  has_scholarship     boolean not null default false,
  synced_at           timestamptz not null default now()
);
alter table public.students_index
  add column if not exists birth_date_heb  text,
  add column if not exists health_fund     text,
  add column if not exists previous_school text,
  add column if not exists street          text,
  add column if not exists house_number    text,
  add column if not exists city            text,
  add column if not exists neighborhood    text;
-- (The father's name is NOT projected: it is derived from the linked donor card, which lives
--  elsewhere in the blob. The PDF worker reads it from there.)
-- NOT unique on purpose: a duplicate in the blob must never make saving the blob fail.
create index if not exists students_index_id_number_idx on public.students_index (id_number) where id_number is not null;
create index if not exists students_index_phones_idx on public.students_index using gin (phones);
alter table public.students_index enable row level security;
drop policy if exists "students_index staff read" on public.students_index;
create policy "students_index staff read" on public.students_index
  for select to authenticated using ((select public.is_cert_staff()));

create or replace function public.refresh_students_index() returns void
language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  select data->'fundraisers' into v from public.app_state where id = 'main';
  if v is null or jsonb_typeof(v) <> 'array' then return; end if;

  insert into public.students_index as si
    (student_id, id_number, id_kind, first_name, last_name, shiur, status, birth_date,
     is_adult_override, email, phones, has_scholarship, birth_date_heb, health_fund, previous_school,
     street, house_number, city, neighborhood, synced_at)
  select f->>'id',
         case when coalesce(f->>'idKind', 'id') = 'passport'
              then nullif(btrim(f->>'idNumber'), '')
              when regexp_replace(coalesce(f->>'idNumber', ''), '\D', '', 'g') = '' then null
              else lpad(regexp_replace(f->>'idNumber', '\D', '', 'g'), 9, '0') end,
         case when f->>'idKind' = 'passport' then 'passport' else 'id' end,
         coalesce(f->>'firstName', ''), coalesce(f->>'lastName', ''),
         nullif(regexp_replace(coalesce(f->>'vaad', ''), '^\s*וועד\s*', ''), ''),
         case when f->>'status' in ('פעיל', 'בוגר', 'עזב') then f->>'status' else 'פעיל' end,
         public.safe_date(f->>'birthDate'),
         case jsonb_typeof(f->'isAdultOverride') when 'boolean' then (f->>'isAdultOverride')::boolean end,
         nullif(lower(btrim(coalesce(f->>'email', ''))), ''),
         coalesce((select array_agg(distinct p) from unnest(array[
            public.norm_phone(f->>'homePhone'), public.norm_phone(f->>'parentMobile'),
            public.norm_phone(f->>'mobile'),    public.norm_phone(f->>'studentMobile')]) p
            where p is not null), '{}'),
         coalesce(f->>'hasScholarship', 'false') in ('true', 't'),
         nullif(btrim(f->>'birthDateHeb'), ''), nullif(btrim(f->>'healthFund'), ''), nullif(btrim(f->>'prevSchool'), ''),
         nullif(btrim(f->>'street'), ''), nullif(btrim(f->>'houseNumber'), ''), nullif(btrim(f->>'city'), ''),
         nullif(btrim(f->>'neighborhood'), ''),
         now()
  from jsonb_array_elements(v) f
  where coalesce(f->>'id', '') <> ''
  on conflict (student_id) do update set
     id_number = excluded.id_number, id_kind = excluded.id_kind, first_name = excluded.first_name,
     last_name = excluded.last_name, shiur = excluded.shiur, status = excluded.status,
     birth_date = excluded.birth_date, is_adult_override = excluded.is_adult_override,
     email = excluded.email, phones = excluded.phones, has_scholarship = excluded.has_scholarship,
     birth_date_heb = excluded.birth_date_heb, health_fund = excluded.health_fund,
     previous_school = excluded.previous_school, street = excluded.street,
     house_number = excluded.house_number, city = excluded.city, neighborhood = excluded.neighborhood,
     synced_at = now()
  where (si.id_number, si.id_kind, si.first_name, si.last_name, si.shiur, si.status, si.birth_date,
         si.is_adult_override, si.email, si.phones, si.has_scholarship, si.birth_date_heb, si.health_fund,
         si.previous_school, si.street, si.house_number, si.city, si.neighborhood)
        is distinct from
        (excluded.id_number, excluded.id_kind, excluded.first_name, excluded.last_name, excluded.shiur,
         excluded.status, excluded.birth_date, excluded.is_adult_override, excluded.email,
         excluded.phones, excluded.has_scholarship, excluded.birth_date_heb, excluded.health_fund,
         excluded.previous_school, excluded.street, excluded.house_number, excluded.city, excluded.neighborhood);

  delete from public.students_index si
  where not exists (select 1 from jsonb_array_elements(v) f where f->>'id' = si.student_id);
end $$;
revoke execute on function public.refresh_students_index() from public, anon, authenticated;
grant execute on function public.refresh_students_index() to service_role;

-- Runs after every save of the blob, but only does work when the students changed.
-- It must NEVER break a save: any failure is downgraded to a warning.
create or replace function public.trg_students_index() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.id = 'main' and (tg_op = 'INSERT' or new.data->'fundraisers' is distinct from old.data->'fundraisers') then
    begin
      perform public.refresh_students_index();
    exception when others then
      raise warning 'students_index refresh failed: %', sqlerrm;
    end;
  end if;
  return null;
end $$;
drop trigger if exists app_state_students_index on public.app_state;
create trigger app_state_students_index
  after insert or update of data on public.app_state
  for each row execute function public.trg_students_index();

-- ── 4. certificate_types ──
create table if not exists public.certificate_types (
  id                       uuid primary key default gen_random_uuid(),
  name                     text not null,
  code                     text not null unique check (code ~ '^[a-z0-9_]+$'),
  active                   boolean not null default true,
  sort_order               int not null default 0,
  ivr_digit                smallint check (ivr_digit between 0 and 9),
  min_age                  int check (min_age is null or min_age between 0 and 120),
  allowed_shiurim          text[] not null default '{}',     -- empty = everyone
  blocked_for_scholarship  boolean not null default false,
  uses_scholarship_text    boolean not null default false,
  template_html            text,                             -- text with {{variables}}
  template_json            jsonb,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);
-- the phone digit is fixed per type (recordings must not shift), so it must be unique
create unique index if not exists certificate_types_ivr_digit_uq on public.certificate_types (ivr_digit) where ivr_digit is not null;
drop trigger if exists trg_certificate_types_touch on public.certificate_types;
create trigger trg_certificate_types_touch before update on public.certificate_types for each row execute function public.cert_touch();

-- ── 5. cert_settings (exactly one row) ──
create table if not exists public.cert_settings (
  id                        boolean primary key default true check (id),
  office_email              text,
  sender_name               text not null default 'עזר תורה - תושיה תפרח',
  daily_limit_per_student   int not null default 5 check (daily_limit_per_student >= 0),
  require_active_status     boolean not null default true,   -- strict: only status "פעיל"
  phone_match_required      boolean not null default false,  -- phone channel only
  school_year_override      text,
  letterhead_footer         text,
  logo_path                 text,
  signature_path            text,
  stamp_path                text,
  provider_daily_limit      int not null default 100 check (provider_daily_limit >= 0), -- e-mail provider's daily quota
  alert_email               text,                             -- notified when the quota runs out
  -- IVR knobs live here, not in code, so they can be fixed without a deploy (Yemot behaviour is unverified)
  ivr_params                jsonb not null default '{
    "confirm_certificate_choice": false,
    "choose_destination": true,
    "id_min_digits": 5, "id_max_digits": 9, "id_timeout": 10,
    "mail_timeout": 30, "mail_keyboard": "EmailKeyboard",
    "read_display": "NO", "read_confirm": "no",
    "max_id_attempts": 3, "max_mail_attempts": 3
  }'::jsonb,
  updated_at                timestamptz not null default now()
);
insert into public.cert_settings (id) values (true) on conflict (id) do nothing;
drop trigger if exists trg_cert_settings_touch on public.cert_settings;
create trigger trg_cert_settings_touch before update on public.cert_settings for each row execute function public.cert_touch();

-- ── 6. certificate_requests ──
create table if not exists public.certificate_requests (
  id                    uuid primary key default gen_random_uuid(),
  requested_at          timestamptz not null default now(),
  source                text not null check (source in ('phone', 'web')),
  student_id            text,                      -- students_index.student_id / DB.fundraisers[].id (nullable: not found)
  student_snapshot      jsonb,                     -- name + shiur at request time (for the log)
  id_number_requested   text,                      -- as keyed in (phone) / chosen (web)
  certificate_type_id   uuid references public.certificate_types(id) on delete set null,
  id_label              text check (id_label in ('id', 'passport')),
  delivery_kind         text check (delivery_kind in ('student', 'office', 'typed')),
  delivery_email        text,
  status                text not null default 'pending'
                          check (status in ('pending', 'processing', 'done', 'failed', 'blocked', 'not_found')),
  block_reason          text,                      -- internal, detailed; never spoken on the phone
  error_message         text,
  attempts              int not null default 0,
  next_attempt_at       timestamptz not null default now(),
  pdf_path              text,                      -- in the private `certificates` bucket
  email_sent_at         timestamptz,
  ivr_call_id           text,
  caller_phone          text,
  requested_by          uuid,                      -- auth user (web)
  requested_by_email    text,
  bypass_reason         text,                      -- admin "override eligibility" reason (web)
  updated_at            timestamptz not null default now()
);
create index if not exists certificate_requests_queue_idx on public.certificate_requests (next_attempt_at) where status in ('pending', 'processing');
create index if not exists certificate_requests_student_day_idx on public.certificate_requests (student_id, requested_at);
create index if not exists certificate_requests_requested_at_idx on public.certificate_requests (requested_at desc);
create index if not exists certificate_requests_status_idx on public.certificate_requests (status, requested_at desc);
drop trigger if exists trg_certificate_requests_touch on public.certificate_requests;
create trigger trg_certificate_requests_touch before update on public.certificate_requests for each row execute function public.cert_touch();

-- ── 7. ivr_sessions (call state; purged after an hour) ──
create table if not exists public.ivr_sessions (
  call_id     text primary key,
  data        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);
create index if not exists ivr_sessions_updated_idx on public.ivr_sessions (updated_at);
create or replace function public.purge_ivr_sessions() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  delete from public.ivr_sessions where updated_at < now() - interval '1 hour';
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.purge_ivr_sessions() from public, anon, authenticated;
grant execute on function public.purge_ivr_sessions() to service_role;

-- ── 8. ivr_prompts ──
create table if not exists public.ivr_prompts (
  key          text primary key,
  tts_text     text not null default '',
  file_path    text,                 -- recording path in Yemot; empty → computerised voice
  description  text,
  sort_order   int not null default 0,
  updated_at   timestamptz not null default now()
);
drop trigger if exists trg_ivr_prompts_touch on public.ivr_prompts;
create trigger trg_ivr_prompts_touch before update on public.ivr_prompts for each row execute function public.cert_touch();

-- ── 9. cert_audit_log ──
create table if not exists public.cert_audit_log (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  actor       text,                  -- e-mail of the signed-in user, or 'system'
  action      text not null,         -- insert | update | delete | manual_issue | override_eligibility | roles_changed …
  entity      text not null,
  entity_id   text,
  details     jsonb
);
create index if not exists cert_audit_log_at_idx on public.cert_audit_log (at desc);

-- audit trigger for admin-editable tables (templates are logged as "changed", not copied)
create or replace function public.trg_cert_audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare o jsonb; n jsonb; k text; diff jsonb := '{}'::jsonb; eid text;
begin
  o := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  n := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  eid := coalesce(n->>'id', n->>'key', o->>'id', o->>'key');
  if tg_op = 'UPDATE' then
    for k in select jsonb_object_keys(n) loop
      if k in ('updated_at') then continue; end if;
      if (n->k) is distinct from (o->k) then
        diff := diff || jsonb_build_object(k,
          case when k in ('template_html', 'template_json') then jsonb_build_object('changed', true)
               else jsonb_build_object('from', o->k, 'to', n->k) end);
      end if;
    end loop;
    if diff = '{}'::jsonb then return null; end if;
  else
    diff := coalesce(n, o) - 'template_html' - 'template_json';
  end if;
  insert into public.cert_audit_log (actor, action, entity, entity_id, details)
  values (coalesce(auth.jwt()->>'email', 'system'), lower(tg_op), tg_table_name, eid, diff);
  return null;
end $$;
revoke execute on function public.trg_cert_audit() from public, anon, authenticated;
do $$
declare t text;
begin
  foreach t in array array['certificate_types', 'cert_settings', 'ivr_prompts'] loop
    execute format('drop trigger if exists trg_%1$s_audit on public.%1$s', t);
    execute format('create trigger trg_%1$s_audit after insert or update or delete on public.%1$s for each row execute function public.trg_cert_audit()', t);
  end loop;
end $$;

-- role/permission changes live in the app_state blob: log them from there
create or replace function public.trg_users_audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare before_r jsonb; after_r jsonb;
begin
  if new.id <> 'main' or new.data->'users' is not distinct from old.data->'users' then return null; end if;
  begin
    select coalesce(jsonb_object_agg(lower(coalesce(u->>'email', u->>'username', '?')), u->>'role'), '{}'::jsonb)
      into before_r from jsonb_array_elements(coalesce(old.data->'users', '[]'::jsonb)) u;
    select coalesce(jsonb_object_agg(lower(coalesce(u->>'email', u->>'username', '?')), u->>'role'), '{}'::jsonb)
      into after_r from jsonb_array_elements(coalesce(new.data->'users', '[]'::jsonb)) u;
    if before_r is distinct from after_r then
      insert into public.cert_audit_log (actor, action, entity, entity_id, details)
      values (coalesce(auth.jwt()->>'email', 'system'), 'roles_changed', 'users', null,
              jsonb_build_object('before', before_r, 'after', after_r));
    end if;
  exception when others then
    raise warning 'users audit failed: %', sqlerrm;   -- never block a save
  end;
  return null;
end $$;
revoke execute on function public.trg_users_audit() from public, anon, authenticated;
drop trigger if exists app_state_users_audit on public.app_state;
create trigger app_state_users_audit after update of data on public.app_state
  for each row execute function public.trg_users_audit();

-- ── 10. RLS ──
alter table public.certificate_types    enable row level security;
alter table public.cert_settings        enable row level security;
alter table public.certificate_requests enable row level security;
alter table public.ivr_sessions         enable row level security;
alter table public.ivr_prompts          enable row level security;
alter table public.cert_audit_log       enable row level security;

-- certificate_types: staff read, admin write
drop policy if exists "certificate_types staff read" on public.certificate_types;
create policy "certificate_types staff read" on public.certificate_types for select to authenticated using ((select public.is_cert_staff()));
drop policy if exists "certificate_types admin write" on public.certificate_types;
create policy "certificate_types admin write" on public.certificate_types for all to authenticated
  using ((select public.is_cert_admin())) with check ((select public.is_cert_admin()));

-- cert_settings: staff read, admin update (the single row is created above; no insert/delete from the browser)
drop policy if exists "cert_settings staff read" on public.cert_settings;
create policy "cert_settings staff read" on public.cert_settings for select to authenticated using ((select public.is_cert_staff()));
drop policy if exists "cert_settings admin update" on public.cert_settings;
create policy "cert_settings admin update" on public.cert_settings for update to authenticated
  using ((select public.is_cert_admin())) with check ((select public.is_cert_admin()));

-- ivr_prompts: staff read, admin write
drop policy if exists "ivr_prompts staff read" on public.ivr_prompts;
create policy "ivr_prompts staff read" on public.ivr_prompts for select to authenticated using ((select public.is_cert_staff()));
drop policy if exists "ivr_prompts admin write" on public.ivr_prompts;
create policy "ivr_prompts admin write" on public.ivr_prompts for all to authenticated
  using ((select public.is_cert_admin())) with check ((select public.is_cert_admin()));

-- certificate_requests: staff read only. Creating / retrying goes through the server (service role).
drop policy if exists "certificate_requests staff read" on public.certificate_requests;
create policy "certificate_requests staff read" on public.certificate_requests for select to authenticated using ((select public.is_cert_staff()));

-- cert_audit_log: admins read; nobody writes from the browser (triggers + server only)
drop policy if exists "cert_audit_log admin read" on public.cert_audit_log;
create policy "cert_audit_log admin read" on public.cert_audit_log for select to authenticated using ((select public.is_cert_admin()));

-- ivr_sessions: RLS on and NO policy → only the service role can touch it.

-- the browser never needs table-level write grants beyond what the policies allow
revoke all on public.ivr_sessions, public.certificate_requests, public.cert_audit_log, public.students_index from anon;
revoke insert, update, delete, truncate on public.certificate_requests, public.cert_audit_log, public.students_index from authenticated;
revoke all on public.ivr_sessions from authenticated;
revoke all on public.certificate_types, public.cert_settings, public.ivr_prompts from anon;
revoke insert, delete, truncate on public.cert_settings from authenticated;

-- ── 11. private Storage (skipped where Storage is not installed, e.g. plain Postgres) ──
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public) values ('certificates', 'certificates', false) on conflict (id) do update set public = false;
    insert into storage.buckets (id, name, public) values ('letterhead', 'letterhead', false) on conflict (id) do update set public = false;

    -- certificates: no client policies at all → only the server (service role) reads/writes; downloads via short signed URLs.
    -- letterhead: admins manage the files; staff may read.
    drop policy if exists "letterhead staff read" on storage.objects;
    create policy "letterhead staff read" on storage.objects for select to authenticated
      using (bucket_id = 'letterhead' and (select public.is_cert_staff()));
    drop policy if exists "letterhead admin write" on storage.objects;
    create policy "letterhead admin write" on storage.objects for all to authenticated
      using (bucket_id = 'letterhead' and (select public.is_cert_admin()))
      with check (bucket_id = 'letterhead' and (select public.is_cert_admin()));
  end if;
end $$;

-- ── 12. seed: certificate types (editable in the UI; nothing is hard-coded in the engine) ──
-- Undecided types are seeded INACTIVE until the open questions are answered.
insert into public.certificate_types (code, name, sort_order, ivr_digit, min_age, allowed_shiurim, blocked_for_scholarship, uses_scholarship_text, active) values
  ('bank',            'אישור לבנק',                   10, 1, null, '{}',                       false, true,  true),
  ('arnona',          'אישור לארנונה',                20, 2, 18,   '{ב,ג,ד,ה,ו,ז}',            false, false, true),
  ('arnona_alef',     'אישור לארנונה לשיעור א',       30, 3, null, '{א}',                      false, false, false),
  ('ravkav_12',       'אישור לרב קו כיתה יב',         40, 4, 18,   '{א,ב}',                    false, false, true),
  ('ravkav',          'אישור לרב קו',                 50, 5, 18,   '{}',                       false, false, true),
  ('student_general', 'אישור תלמיד כללי',             60, 6, null, '{}',                       false, true,  false),
  ('student_no_scholarship', 'אישור תלמיד בלי פירוט מלגה', 70, 7, null, '{}',                  false, false, true),
  ('temporary',       'אישור זמני',                   80, 8, null, '{}',                       false, false, true)
on conflict (code) do nothing;

-- ── 13. seed: settings (the row exists) and spoken prompts (editable; recordings override TTS) ──
insert into public.ivr_prompts (key, tts_text, description, sort_order) values
  ('שלום',                  'שלום',                                                       'ברכה לפני שם התלמיד', 10),
  ('שלום_הקש_מספר',         'שלום, הקש את מספר תעודת הזהות או הדרכון של התלמיד ובסיום סולמית', 'פתיחת השיחה', 20),
  ('לא_נמצא',               'המספר שהוקש לא נמצא, נסה שנית',                              'מספר לא נמצא, הקשה חוזרת', 30),
  ('לא_נמצא_סיום',          'המספר לא נמצא במערכת, פנה למזכירות. להתראות',                'סיום אחרי כמה ניסיונות', 40),
  ('שאלת_סוג_מסמך',         'לתעודת זהות הקש 1, לדרכון הקש 2',                            'בחירת סוג מסמך', 50),
  ('תעודת_זהות',            'תעודת זהות',                                                 'אישור הבחירה: תעודת זהות', 60),
  ('דרכון',                 'דרכון',                                                      'אישור הבחירה: דרכון', 70),
  ('אישור_בחירה',           'לאישור הקש 1, לשינוי הקש 2',                                 'אישור בחירת סוג המסמך', 80),
  ('בחירת_יעד',             'לשליחה למייל המשרד הקש 1, להקשת כתובת מייל הקש 2',           'תפריט יעד', 90),
  ('הקש_מייל',              'הקש את כתובת המייל',                                         'בקשת כתובת מייל', 100),
  ('מייל_לא_תקין',          'כתובת המייל אינה תקינה, נסה שנית',                           'מייל לא תקין', 110),
  ('הצלחה',                 'האישור יישלח בדקות הקרובות למייל התלמיד. להתראות',           'הצלחה: למייל התלמיד', 120),
  ('הצלחה_משרד',            'האישור יישלח בדקות הקרובות למייל המשרד. להתראות',            'הצלחה: למייל המשרד', 130),
  ('הצלחה_מייל_שהוקש',      'האישור יישלח בדקות הקרובות לכתובת שהוקשה. להתראות',          'הצלחה: למייל שהוקש', 140),
  ('הצלחה_מזכירות',         'האישור יישלח בדקות הקרובות למזכירות. להתראות',               'הצלחה: למזכירות (אין מייל לתלמיד)', 150),
  ('חסום_מלגה',             'לא ניתן להפיק אישור זה בקו הטלפוני, פנה למזכירות. להתראות', 'חסימה כללית', 160),
  ('חסום_טלפון',            'לא ניתן להפיק אישור זה בקו הטלפוני, פנה למזכירות. להתראות', 'חסימה כללית', 170),
  ('חסום_אין_מייל',         'לא ניתן להפיק אישור זה בקו הטלפוני, פנה למזכירות. להתראות', 'חסימה כללית', 180),
  ('חסום_לא_פעיל',          'לא ניתן להפיק אישור, פנה למזכירות. להתראות',                 'תלמיד לא פעיל', 190),
  ('חסום_לא_זכאי',          'אינך זכאי לאישור זה, פנה למזכירות. להתראות',                 'לא זכאי', 200),
  ('חסום_מכסה_יומית',       'הגעת למכסת האישורים היומית, נסה שוב מחר. להתראות',           'מכסה יומית', 210),
  ('חסום_עומס',             'המערכת עמוסה כרגע, נסה שוב מאוחר יותר. להתראות',             'מכסת שליחה כללית', 220),
  ('שגיאה_כללית',           'אירעה שגיאה, נסה שוב מאוחר יותר. להתראות',                   'שגיאה', 230)
on conflict (key) do nothing;

-- per certificate type: menu line and spoken name
insert into public.ivr_prompts (key, tts_text, description, sort_order)
select 'תפריט_' || code, 'ל' || name || ' הקש ' || ivr_digit, 'שורת תפריט: ' || name, 300 + sort_order
from public.certificate_types where ivr_digit is not null
on conflict (key) do nothing;
insert into public.ivr_prompts (key, tts_text, description, sort_order)
select 'שם_אישור_' || code, name, 'שם האישור בהודעת ההצלחה: ' || name, 400 + sort_order
from public.certificate_types
on conflict (key) do nothing;

-- ── 14. fill the projection now ──
select public.refresh_students_index();
