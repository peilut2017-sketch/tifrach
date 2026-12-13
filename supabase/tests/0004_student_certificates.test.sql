-- Tests for migration 0004. Run by qa/test-sql.sh (plain Postgres + Supabase stubs).
-- Output: one "PASS name" / "FAIL name" NOTICE per check; any FAIL raises and stops the run.
create schema if not exists t;
create or replace function t.ok(name text, cond boolean) returns void language plpgsql as $$
begin
  if cond is true then raise notice 'PASS %', name; else raise exception 'FAIL %', name; end if;
end $$;
create or replace function t.as_user(em text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('email', em, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;
grant usage on schema t to anon, authenticated, service_role;
grant execute on all functions in schema t to anon, authenticated, service_role;

-- ── fixture: users + students in the app blob ──
update public.app_state set data = jsonb_build_object(
  'users', jsonb_build_array(
    jsonb_build_object('email', 'root@x.com',  'role', 'superadmin'),
    jsonb_build_object('email', 'admin@x.com', 'role', 'admin'),
    jsonb_build_object('email', 'sec@x.com',   'role', 'editor'),
    jsonb_build_object('email', 'view@x.com',  'role', 'viewer')),
  'fundraisers', jsonb_build_array(
    jsonb_build_object('id','FR1','firstName','יוסף','lastName','כהן','vaad','וועד א','idNumber','12345','parentMobile','050-111-1111','homePhone','02-5551111','birthDate','2008-03-01','email',' Y@Mail.com ','hasScholarship',true,'isAdultOverride',null,'birthDateHeb','כ״ג כסלו תשס״ח','healthFund','מכבי','prevSchool','ת״ת','street','הרב קוק','houseNumber','12','city','בית שמש','neighborhood',' '),
    jsonb_build_object('id','FR2','firstName','דוד','lastName','לוי','vaad','ב','idKind','passport','idNumber','AB123456','studentMobile','+972521234567','status','בוגר','birthDate','2008-02-31','isAdultOverride',true),
    jsonb_build_object('id','FR3','firstName','משה','lastName','פרץ','vaad','','status','weird'),
    jsonb_build_object('id','FR4','firstName','ללא','lastName','מספר'))
) where id = 'main';

-- 1. projection after the update trigger
do $$ declare r record; begin
  perform t.ok('4 students projected', (select count(*) from public.students_index) = 4);
  select * into r from public.students_index where student_id = 'FR1';
  perform t.ok('id zero-padded to 9', r.id_number = '000012345');
  perform t.ok('shiur "וועד א" → "א"', r.shiur = 'א');
  perform t.ok('phones normalised (050…, 02…)', r.phones @> array['0501111111', '025551111'] and cardinality(r.phones) = 2);
  perform t.ok('email trimmed + lower-cased', r.email = 'y@mail.com');
  perform t.ok('scholarship + birth date', r.has_scholarship and r.birth_date = date '2008-03-01');
  perform t.ok('address / HMO / school / Hebrew birth date projected (blank → null)', r.street = 'הרב קוק' and r.house_number = '12' and r.city = 'בית שמש' and r.neighborhood is null and r.health_fund = 'מכבי' and r.previous_school = 'ת״ת' and r.birth_date_heb = 'כ״ג כסלו תשס״ח');
  select * into r from public.students_index where student_id = 'FR2';
  perform t.ok('passport kept as typed', r.id_kind = 'passport' and r.id_number = 'AB123456');
  perform t.ok('+972 phone → 0…', r.phones = array['0521234567']);
  perform t.ok('impossible date → null, not an error', r.birth_date is null);
  perform t.ok('adult override carried', r.is_adult_override is true and r.status = 'בוגר');
  select * into r from public.students_index where student_id = 'FR3';
  perform t.ok('unknown/empty status → פעיל, empty shiur → null', r.status = 'פעיל' and r.shiur is null);
  select * into r from public.students_index where student_id = 'FR4';
  perform t.ok('student without id has null id_number', r.id_number is null);
end $$;

-- 2. only changed rows are touched; removed students disappear
do $$ declare before_ts timestamptz; begin
  select synced_at into before_ts from public.students_index where student_id = 'FR1';
  perform pg_sleep(0.05);
  update public.app_state set data = jsonb_set(data, '{donors}', '[{"id":"D1"}]') where id = 'main';
  perform t.ok('non-student save leaves the projection untouched', (select synced_at from public.students_index where student_id = 'FR1') = before_ts);
  update public.app_state set data = jsonb_set(data, '{fundraisers,0,lastName}', '"שונה"') where id = 'main';
  perform t.ok('edit propagates', (select last_name from public.students_index where student_id = 'FR1') = 'שונה');
  update public.app_state set data = jsonb_set(data, '{fundraisers}', (data->'fundraisers') - 3) where id = 'main';
  perform t.ok('deleted student removed from projection', (select count(*) from public.students_index) = 3);
end $$;

-- 3. a broken blob must never block a save
do $$ begin
  update public.app_state set data = jsonb_set(data, '{fundraisers}', '"not an array"') where id = 'main';
  perform t.ok('garbage fundraisers value does not fail the save', true);
  update public.app_state set data = jsonb_set(data, '{fundraisers}', '[{"id":"FR1","firstName":"יוסף","lastName":"כהן","birthDate":"zzz","isAdultOverride":"maybe","hasScholarship":"x"}]') where id = 'main';
  perform t.ok('malformed fields degrade to null/false', (select birth_date is null and is_adult_override is null and not has_scholarship from public.students_index where student_id = 'FR1'));
  -- restore
  update public.app_state set data = jsonb_set(data, '{fundraisers}', jsonb_build_array(
    jsonb_build_object('id','FR1','firstName','יוסף','lastName','כהן','vaad','א'))) where id = 'main';
end $$;

-- 4. seed data
do $$ begin
  perform t.ok('8 certificate types seeded', (select count(*) from public.certificate_types) = 8);
  perform t.ok('undecided types are inactive', (select bool_and(not active) from public.certificate_types where code in ('arnona_alef', 'student_general')));
  perform t.ok('settings row exists with defaults', (select daily_limit_per_student = 5 and require_active_status from public.cert_settings));
  perform t.ok('every type has a menu + name prompt', (select count(*) from public.ivr_prompts where key like 'תפריט\_%' escape '\') = 8
                                                      and (select count(*) from public.ivr_prompts where key like 'שם\_אישור\_%' escape '\') = 8);
  perform t.ok('all 23 base prompts present', (select count(*) from public.ivr_prompts where key not like 'תפריט\_%' escape '\' and key not like 'שם\_אישור\_%' escape '\') = 23);
end $$;
do $$ begin
  begin insert into public.certificate_types (code, name, ivr_digit) values ('dup', 'x', 1);
        perform t.ok('duplicate IVR digit rejected', false);
  exception when unique_violation then perform t.ok('duplicate IVR digit rejected', true); end;
  begin insert into public.cert_settings (id) values (false);
        perform t.ok('settings stays a single row', false);
  exception when check_violation or unique_violation then perform t.ok('settings stays a single row', true); end;
end $$;

-- 5. RLS: anonymous gets nothing
do $$ declare n int; tbl text; begin
  set local role anon;
  foreach tbl in array array['students_index','certificate_types','cert_settings','certificate_requests','ivr_sessions','ivr_prompts','cert_audit_log'] loop
    begin
      execute format('select count(*) from public.%I', tbl) into n;
      perform t.ok('anon sees nothing in ' || tbl, n = 0);
    exception when insufficient_privilege then perform t.ok('anon blocked from ' || tbl, true); end;
  end loop;
end $$;

-- 6. RLS: viewer sees nothing; secretary (editor) reads but cannot change rules
do $$ declare n int; begin
  perform t.as_user('view@x.com');
  perform t.ok('viewer: no types', (select count(*) from public.certificate_types) = 0);
  perform t.ok('viewer: no students', (select count(*) from public.students_index) = 0);
  perform t.ok('viewer: no prompts', (select count(*) from public.ivr_prompts) = 0);
end $$;
do $$ declare n int; begin
  perform t.as_user('sec@x.com');
  perform t.ok('secretary reads types', (select count(*) from public.certificate_types) = 8);
  perform t.ok('secretary reads students', (select count(*) from public.students_index) >= 1);
  perform t.ok('secretary reads settings', (select count(*) from public.cert_settings) = 1);
  update public.certificate_types set min_age = 99 where code = 'bank'; get diagnostics n = row_count;
  perform t.ok('secretary cannot edit a type', n = 0);
  update public.cert_settings set daily_limit_per_student = 99; get diagnostics n = row_count;
  perform t.ok('secretary cannot edit settings', n = 0);
  update public.ivr_prompts set tts_text = 'x' where key = 'שלום'; get diagnostics n = row_count;
  perform t.ok('secretary cannot edit prompts', n = 0);
  begin insert into public.certificate_types (code, name) values ('hack', 'x'); perform t.ok('secretary cannot create a type', false);
  exception when insufficient_privilege or others then perform t.ok('secretary cannot create a type', true); end;
  begin insert into public.certificate_requests (source) values ('web'); perform t.ok('secretary cannot insert requests directly', false);
  exception when others then perform t.ok('secretary cannot insert requests directly', true); end;
  begin perform 1 from public.ivr_sessions; perform t.ok('secretary cannot read ivr_sessions', false);
  exception when insufficient_privilege then perform t.ok('secretary cannot read ivr_sessions', true); end;
  perform t.ok('secretary cannot read the audit log', (select count(*) from public.cert_audit_log) = 0);
  begin perform public.refresh_students_index(); perform t.ok('secretary cannot run refresh_students_index', false);
  exception when insufficient_privilege then perform t.ok('secretary cannot run refresh_students_index', true); end;
  begin perform public.purge_ivr_sessions(); perform t.ok('secretary cannot purge sessions', false);
  exception when insufficient_privilege then perform t.ok('secretary cannot purge sessions', true); end;
end $$;

-- 7. admin edits → applied + audited with the actor
do $$ declare n int; begin
  perform t.as_user('admin@x.com');
  update public.certificate_types set min_age = 17, template_html = 'x {{שם}}' where code = 'arnona'; get diagnostics n = row_count;
  perform t.ok('admin edits a type', n = 1);
  update public.cert_settings set office_email = 'office@x.com', daily_limit_per_student = 3; get diagnostics n = row_count;
  perform t.ok('admin edits settings', n = 1);
  update public.ivr_prompts set file_path = '/rec/1', tts_text = 'שלום עולם' where key = 'שלום'; get diagnostics n = row_count;
  perform t.ok('admin edits a prompt', n = 1);
  perform t.ok('admin reads the audit log', (select count(*) from public.cert_audit_log) >= 3);
  perform t.ok('audit records the actor and the diff', exists (select 1 from public.cert_audit_log where entity = 'certificate_types' and actor = 'admin@x.com' and details->'min_age'->>'to' = '17'));
  perform t.ok('template text is logged as "changed", not copied', exists (select 1 from public.cert_audit_log where details->'template_html'->>'changed' = 'true'));
  begin delete from public.cert_settings; get diagnostics n = row_count; perform t.ok('settings row cannot be deleted from the browser', n = 0);
  exception when insufficient_privilege then perform t.ok('settings row cannot be deleted from the browser', true); end;
end $$;

-- 8. role changes are audited
do $$ begin
  update public.app_state set data = jsonb_set(data, '{users,2,role}', '"admin"') where id = 'main';
  perform t.ok('role change logged', exists (select 1 from public.cert_audit_log where action = 'roles_changed' and details->'after'->>'sec@x.com' = 'admin' and details->'before'->>'sec@x.com' = 'editor'));
  update public.app_state set data = jsonb_set(data, '{users,2,role}', '"editor"') where id = 'main';
end $$;

-- 9. server side (service role) can do everything the app needs
do $$ declare n int; begin
  set local role service_role;
  insert into public.certificate_requests (source, student_id, status) values ('phone', 'FR1', 'pending');
  perform t.ok('service role writes requests', (select count(*) from public.certificate_requests) = 1);
  insert into public.ivr_sessions (call_id, data, updated_at) values ('old', '{}', now() - interval '2 hours'), ('fresh', '{}', now());
  n := public.purge_ivr_sessions();
  perform t.ok('purge removes only sessions older than an hour', n = 1 and (select count(*) from public.ivr_sessions) = 1);
  begin insert into public.certificate_requests (source) values ('fax'); perform t.ok('invalid source rejected', false);
  exception when check_violation then perform t.ok('invalid source rejected', true); end;
  begin update public.certificate_requests set status = 'weird'; perform t.ok('invalid status rejected', false);
  exception when check_violation then perform t.ok('invalid status rejected', true); end;
end $$;
